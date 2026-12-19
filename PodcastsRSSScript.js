/**
 * Podcasts (RSS) - a source plugin for Grayjay
 *
 * Plays any podcast straight from its RSS/Atom feed, the way a podcast app such as
 * AntennaPod does. There is no account and no platform in the middle: a "channel" is a
 * feed, an "episode" is an <item> with an audio or video enclosure.
 *
 * URL scheme
 *   Channel : https://antennapod.org/deeplink/subscribe/?url=<feed url>
 *   Episode : https://antennapod.org/deeplink/subscribe/?url=<feed url>&episode=<guid>[&chapters=1]
 *
 *   The channel form is AntennaPod's documented "subscribe" deep link, so links shared
 *   from AntennaPod open here and links shared from here open in AntennaPod. Raw feed
 *   URLs and feed:// / pcast:// / podcast:// / antennapod-subscribe:// links work too.
 *
 * Unofficial. Not affiliated with AntennaPod, Apple, fyyd, gpodder.net or FUTO.
 */
(function () {
    "use strict";

    // ------------------------------------------------------------------------------------
    // Constants
    // ------------------------------------------------------------------------------------
    const PLATFORM = "PodcastsRSS";
    const DEEPLINK = "https://antennapod.org/deeplink/subscribe/";
    const WRAPPER_RE = /^https?:\/\/(?:www\.)?antennapod\.org\/deeplink\/subscribe\/?\?([^#]*)/i;
    const WRAPPER_IN_TEXT_RE = /(?:^|\s)(https?:\/\/(?:www\.)?antennapod\.org\/deeplink\/subscribe\/?\?[^\s<>"']+)/i;
    const PODCAST_SCHEME_RE = /^(?:feed|pcast|podcast|itpcs?|rss|antennapod-subscribe):/i;
    const NOT_FEED_HOSTS = /(?:^|\.)(?:youtube\.com|youtu\.be|youtube-nocookie\.com|antennapod\.org)$/;

    const PAGE_SIZE = 20;
    const MAX_DESCRIPTION = 12000;          // characters kept per description
    const FEED_TTL_MS = 5 * 60 * 1000;      // how long a downloaded feed is reused
    const FEED_CACHE_MAX_ENTRIES = 3;
    const FEED_CACHE_MAX_CHARS = 6 * 1024 * 1024;
    const HOME_TTL_MS = 10 * 60 * 1000;
    const HOME_SHOWS = 30;
    const SEARCH_LIMIT = 40;
    const MAX_FEED_PAGES = 8;               // RFC 5005 "next" pages followed when looking up one episode
    const MAX_PAGER_PAGES = 200;            // ... and when scrolling a channel

    const ITUNES = "https://itunes.apple.com";
    const CHARTS = "https://rss.marketingtools.apple.com/api/v2";
    const FYYD = "https://api.fyyd.de/0.2";
    const GPODDER = "https://gpodder.net";
    const FEED_ACCEPT = "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5";

    const DIRECTORY_APPLE = 0, DIRECTORY_FYYD = 1, DIRECTORY_GPODDER = 2, DIRECTORY_ALL = 3;

    // ------------------------------------------------------------------------------------
    // State (per plugin instance)
    // ------------------------------------------------------------------------------------
    let config = {};
    let settings = {};
    let countries = ["us"];
    const feedCache = new Map();    // canonical feed url -> { feed, time }
    const feedAliases = new Map();  // requested url -> canonical feed url (after feed discovery)
    let homeCache = null;

    // ------------------------------------------------------------------------------------
    // Small helpers
    // ------------------------------------------------------------------------------------
    function note(message) {
        try { bridge.log("[Podcasts RSS] " + message); } catch (e) { /* logging is best effort */ }
    }

    /**
     * Copies a string so it no longer points into the (multi-megabyte) feed text it was cut
     * from. V8 represents substrings as views of their parent; without this, one retained
     * episode title would keep its whole feed in memory.
     */
    function own(s) {
        return (typeof s === "string" && s.length > 12) ? (" " + s).slice(1) : s;
    }

    function toInt(v) {
        const n = parseInt(v, 10);
        return isFinite(n) && n > 0 ? n : 0;
    }

    function enc(s) {
        let out;
        try { out = encodeURIComponent(s); }
        catch (e) { out = encodeURIComponent(String(s).replace(/[\uD800-\uDFFF]/g, "")); }
        // Also escape the characters encodeURIComponent leaves alone that Grayjay's own URL
        // detection does not accept, so every URL this plugin produces is recognised as one.
        return out.replace(/[!*'()]/g, function (c) { return "%" + c.charCodeAt(0).toString(16).toUpperCase(); });
    }

    function safeDecode(s) {
        try { return decodeURIComponent(s); }
        catch (e) {
            return String(s).replace(/%([0-9a-fA-F]{2})/g, function (m, h) {
                const c = parseInt(h, 16);
                return c < 128 ? String.fromCharCode(c) : m;
            });
        }
    }

    function parseQuery(qs) {
        const out = Object.create(null);
        const parts = String(qs || "").split("&");
        for (let i = 0; i < parts.length; i++) {
            const part = parts[i];
            if (!part) continue;
            const eq = part.indexOf("=");
            const key = safeDecode(eq < 0 ? part : part.substring(0, eq)).toLowerCase();
            if (!(key in out)) out[key] = eq < 0 ? "" : part.substring(eq + 1);
        }
        return out;
    }

    function hostOf(url) {
        const m = /^[a-z][a-z0-9+.-]*:\/\/([^\/?#]+)/i.exec(String(url || ""));
        return m ? m[1].replace(/^.*@/, "").toLowerCase() : "";
    }

    /** Resolves a possibly relative URL found in a feed against the feed's own URL. */
    function absoluteUrl(href, base) {
        const h = String(href || "").trim();
        if (!h) return "";
        if (/^https?:\/\//i.test(h)) return h;
        if (/^[a-z][a-z0-9+.-]*:/i.test(h)) return "";                // mailto:, data:, javascript: ...
        const m = /^(https?:)\/\/([^\/?#]+)([^?#]*)(\?[^#]*)?/i.exec(String(base || ""));
        if (!m) return "";
        const origin = m[1] + "//" + m[2];
        const basePath = m[3] || "/";
        if (h.indexOf("//") === 0) return m[1] + h;
        if (h.charAt(0) === "/") return origin + h;
        if (h.charAt(0) === "?") return origin + basePath + h;
        if (h.charAt(0) === "#") return origin + basePath + (m[4] || "");
        // A relative path: resolve it against the base's folder, folding "./" and "../".
        const cut = h.search(/[?#]/);
        const relPath = cut < 0 ? h : h.substring(0, cut);
        const suffix = cut < 0 ? "" : h.substring(cut);
        const segments = basePath.substring(0, basePath.lastIndexOf("/") + 1).split("/");
        segments.pop();
        const parts = relPath.split("/");
        for (let i = 0; i < parts.length; i++) {
            if (parts[i] === ".") continue;
            if (parts[i] === "..") { if (segments.length > 1) segments.pop(); continue; }
            segments.push(parts[i]);
        }
        return origin + (segments.join("/") || "/") + suffix;
    }

    // ------------------------------------------------------------------------------------
    // Feed URLs and this plugin's own URL scheme
    // ------------------------------------------------------------------------------------

    /**
     * Turns anything a person might paste (feed://..., a bare host, an AntennaPod link,
     * a subscribeonandroid.com link) into a plain http(s) feed URL. Returns null if it
     * cannot be one.
     */
    function normalizeFeedUrl(raw, depth) {
        if (raw === null || raw === undefined) return null;
        let s = String(raw).trim().replace(/^<+|>+$/g, "");
        if (!s || s.length > 4000) return null;
        depth = depth || 0;

        for (let guard = 0; guard < 4; guard++) {
            const m = /^(feed|pcast|podcast|itpcs?|rss|antennapod-subscribe):(?:\/\/)?/i.exec(s);
            if (!m) break;
            s = s.substring(m[0].length);
        }

        const wrapped = WRAPPER_RE.exec(s);
        if (wrapped) {
            if (depth > 2) return null;
            const q = parseQuery(wrapped[1]);
            if (!q.url) return null;
            let inner = safeDecode(q.url);
            if (/^https?%3A/i.test(inner)) inner = safeDecode(inner);
            return normalizeFeedUrl(inner, depth + 1);
        }

        s = s.replace(/^(?:https?:\/\/)?(?:www\.)?subscribeonandroid\.com\//i, "");
        if (!s) return null;
        if (s.indexOf("//") === 0) s = "https:" + s;
        else if (!/^https?:\/\//i.test(s)) {
            // "ftp://x", "mailto:x" and "javascript:x" are other schemes; "example.com:8080/feed" is a host and port
            if (/^[a-z][a-z0-9+.-]*:(?!\d+(?:[\/?#]|$))/i.test(s)) return null;
            s = "https://" + s;
        }

        const m = /^(https?):\/\/([^\/?#]+)([^#]*)/i.exec(s);
        if (!m) return null;
        const authority = m[2];
        const at = authority.lastIndexOf("@");
        const userinfo = at >= 0 ? authority.substring(0, at + 1) : "";
        const hostport = (at >= 0 ? authority.substring(at + 1) : authority).toLowerCase();
        const hostname = hostport.replace(/:\d+$/, "");
        const isIp6 = /^\[[0-9a-f:.]+\]$/.test(hostname);
        if (!isIp6) {
            if (!/^[a-z0-9\u00a1-\uffff][a-z0-9\u00a1-\uffff.-]*$/.test(hostname)) return null;
            if (hostname.indexOf(".") < 0 && hostname !== "localhost") return null;
        }
        const rest = (m[3] || "").replace(/\s/g, "%20");
        return m[1].toLowerCase() + "://" + userinfo + hostport + rest;
    }

    /** True for bare http(s) URLs that are recognisably a feed rather than a web page. */
    function looksLikeFeedUrl(url) {
        const m = /^https?:\/\/([^\/?#]+)([^?#]*)(\?[^#]*)?/i.exec(String(url));
        if (!m) return false;
        const host = m[1].toLowerCase().replace(/^.*@/, "").replace(/:\d+$/, "");
        if (NOT_FEED_HOSTS.test(host)) return false;
        const path = (m[2] || "").toLowerCase();
        const query = (m[3] || "").toLowerCase();
        if (/^(?:feeds?|rss)\./.test(host)) return true;
        if (/\.(?:rss|xml|atom|rdf)$/.test(path)) return true;
        if (/(?:^|\/)(?:feeds?|rss2?|atom|rssfeed)(?:\/|$)/.test(path)) return true;
        if (/(?:^|\/)(?:feed|rss|podcast)\.php$/.test(path)) return true;
        if (/(?:^|\/)(?:podcasts?[-_.]?(?:xml|rss|feed)|(?:rss|xml)[-_.]?feed|feed[-_.]?(?:rss|xml|podcast))(?:\/|\.|$)/.test(path)) return true;
        if (/[?&](?:format|type|output|fmt|alt)=(?:rss2?|atom|podcast|xml)(?:&|$)/.test(query)) return true;
        if (/[?&]feed=/.test(query)) return true;
        return false;
    }

    function channelUrl(feedUrl) {
        return DEEPLINK + "?url=" + enc(feedUrl);
    }

    function episodeUrl(feedUrl, guid, hasChapters) {
        return DEEPLINK + "?url=" + enc(feedUrl) + "&episode=" + enc(guid) + (hasChapters ? "&chapters=1" : "");
    }

    /**
     * Parses a URL this plugin may own.
     * Returns { feed, guid, chapters, title } or null. guid is null for a channel.
     */
    function parseRef(input) {
        if (typeof input !== "string") return null;
        let s = input.trim();
        if (!s || s.length > 8000) return null;
        if (/\s/.test(s)) {
            // AntennaPod's "Share" hands other apps the podcast's title, a blank line and then the
            // link. Grayjay passes that text along untouched, so accept it as it stands.
            const inText = WRAPPER_IN_TEXT_RE.exec(s);
            if (!inText) return null;
            s = inText[1];
        }

        const wrapped = WRAPPER_RE.exec(s);
        if (wrapped) {
            const q = parseQuery(wrapped[1]);
            if (!q.url) return null;
            const feed = normalizeFeedUrl(s, 0);
            if (!feed) return null;
            const ref = { feed: feed, guid: null, chapters: false, title: "" };
            if (q.episode) {
                ref.guid = safeDecode(q.episode);
                ref.chapters = q.chapters === "1";
            }
            if (q.title) ref.title = safeDecode(q.title.replace(/\+/g, " ")).trim();
            return ref;
        }
        if (PODCAST_SCHEME_RE.test(s)) {
            const feed = normalizeFeedUrl(s, 0);
            return feed ? { feed: feed, guid: null, chapters: false, title: "" } : null;
        }
        if (/^https?:\/\//i.test(s) && looksLikeFeedUrl(s)) {
            const feed = normalizeFeedUrl(s, 0);
            return feed ? { feed: feed, guid: null, chapters: false, title: "" } : null;
        }
        return null;
    }

    /**
     * Finds a feed address inside a search query: a pasted link (possibly with other text
     * around it, as in AntennaPod's "share" text) or a bare host/path that looks like a feed.
     */
    function feedUrlFromQuery(query) {
        const q = String(query || "").trim();
        if (!q || q.length > 4000) return null;
        const tokens = q.split(/\s+/);
        for (let i = 0; i < tokens.length; i++) {
            const t = tokens[i].replace(/^[<("']+|[>)"',;]+$/g, "");
            if (!t) continue;
            if (WRAPPER_RE.test(t) || PODCAST_SCHEME_RE.test(t)) {
                const feed = normalizeFeedUrl(t, 0);
                if (feed) return feed;
            } else if (/^https?:\/\//i.test(t)) {
                if (looksLikeFeedUrl(t)) return normalizeFeedUrl(t, 0);
            } else if (tokens.length === 1 && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S+$/i.test(t) && looksLikeFeedUrl("https://" + t)) {
                return normalizeFeedUrl(t, 0);
            }
        }
        return null;
    }

    // ------------------------------------------------------------------------------------
    // Text decoding
    // ------------------------------------------------------------------------------------
    const ENTITIES = (function () {
        const src = "amp:38 lt:60 gt:62 quot:34 apos:39 nbsp:160 iexcl:161 cent:162 pound:163 curren:164 yen:165 " +
            "brvbar:166 sect:167 uml:168 copy:169 ordf:170 laquo:171 not:172 reg:174 macr:175 deg:176 plusmn:177 " +
            "sup2:178 sup3:179 acute:180 micro:181 para:182 middot:183 cedil:184 sup1:185 ordm:186 raquo:187 " +
            "frac14:188 frac12:189 frac34:190 iquest:191 Agrave:192 Aacute:193 Acirc:194 Atilde:195 Auml:196 " +
            "Aring:197 AElig:198 Ccedil:199 Egrave:200 Eacute:201 Ecirc:202 Euml:203 Igrave:204 Iacute:205 " +
            "Icirc:206 Iuml:207 ETH:208 Ntilde:209 Ograve:210 Oacute:211 Ocirc:212 Otilde:213 Ouml:214 times:215 " +
            "Oslash:216 Ugrave:217 Uacute:218 Ucirc:219 Uuml:220 Yacute:221 THORN:222 szlig:223 agrave:224 " +
            "aacute:225 acirc:226 atilde:227 auml:228 aring:229 aelig:230 ccedil:231 egrave:232 eacute:233 " +
            "ecirc:234 euml:235 igrave:236 iacute:237 icirc:238 iuml:239 eth:240 ntilde:241 ograve:242 oacute:243 " +
            "ocirc:244 otilde:245 ouml:246 divide:247 oslash:248 ugrave:249 uacute:250 ucirc:251 uuml:252 " +
            "yacute:253 thorn:254 yuml:255 OElig:338 oelig:339 Scaron:352 scaron:353 Yuml:376 circ:710 tilde:732 " +
            "ensp:8194 emsp:8195 thinsp:8201 zwnj:8204 zwj:8205 ndash:8211 mdash:8212 lsquo:8216 rsquo:8217 " +
            "sbquo:8218 ldquo:8220 rdquo:8221 bdquo:8222 dagger:8224 Dagger:8225 bull:8226 hellip:8230 " +
            "permil:8240 prime:8242 Prime:8243 lsaquo:8249 rsaquo:8250 euro:8364 trade:8482 larr:8592 uarr:8593 " +
            "rarr:8594 darr:8595 minus:8722 hearts:9829";
        const map = Object.create(null);
        src.split(" ").forEach(function (pair) {
            const i = pair.indexOf(":");
            map[pair.substring(0, i)] = String.fromCharCode(parseInt(pair.substring(i + 1), 10));
        });
        map.shy = "";
        return map;
    })();

    // Numeric references 128-159 are Windows-1252 characters in practice (old CMS exports).
    const CP1252 = [8364, 0, 8218, 402, 8222, 8230, 8224, 8225, 710, 8240, 352, 8249, 338, 0, 381, 0,
        0, 8216, 8217, 8220, 8221, 8226, 8211, 8212, 732, 8482, 353, 8250, 339, 0, 382, 376];

    function decodeEntities(s) {
        if (!s || s.indexOf("&") < 0) return s || "";
        return s.replace(/&(#[xX][0-9a-fA-F]{1,8}|#[0-9]{1,8}|[A-Za-z][A-Za-z0-9]{1,30});/g, function (m, body) {
            if (body.charCodeAt(0) === 35) {
                const hex = (body.charCodeAt(1) | 32) === 120;
                let code = hex ? parseInt(body.substring(2), 16) : parseInt(body.substring(1), 10);
                if (code >= 128 && code <= 159) code = CP1252[code - 128];
                if (!(code > 0) || code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF)) return "";
                if (code < 32 && code !== 9 && code !== 10 && code !== 13) return "";
                return String.fromCodePoint(code);
            }
            const v = ENTITIES[body];
            return v === undefined ? m : v;
        });
    }

    /** Inner XML of a text element -> its text. Handles CDATA sections, comments and entities. */
    function xmlText(raw) {
        if (!raw) return "";
        if (raw.indexOf("<!") < 0) return decodeEntities(raw);
        let out = "";
        let pos = 0;
        const n = raw.length;
        while (pos < n) {
            const c = raw.indexOf("<![CDATA[", pos);
            const m = raw.indexOf("<!--", pos);
            let next, cdata;
            if (c >= 0 && (m < 0 || c < m)) { next = c; cdata = true; }
            else if (m >= 0) { next = m; cdata = false; }
            else { out += decodeEntities(raw.substring(pos)); break; }
            if (next > pos) out += decodeEntities(raw.substring(pos, next));
            if (cdata) {
                const e = raw.indexOf("]]>", next + 9);
                if (e < 0) { out += raw.substring(next + 9); break; }
                out += raw.substring(next + 9, e);
                pos = e + 3;
            } else {
                const e = raw.indexOf("-->", next + 4);
                if (e < 0) break;
                pos = e + 3;
            }
        }
        return out;
    }

    /** Titles and names: no markup, entities resolved, whitespace collapsed. */
    function plainText(raw) {
        let s = xmlText(raw);
        if (!s) return "";
        if (s.indexOf("<") >= 0) s = s.replace(/<\/?[A-Za-z][^<>]*>/g, "");
        s = decodeEntities(s);
        return s.replace(/\s+/g, " ").trim();
    }

    /**
     * Descriptions and show notes. Grayjay renders these as HTML and turns every newline
     * into a line break, so HTML is flattened onto one line and plain text is left alone.
     */
    function richText(raw, limit) {
        let s = xmlText(raw).trim();
        if (!s) return "";
        if (/<(?:p|br|div|a|ul|ol|li|span|strong|em|b|i|u|h[1-6]|img|blockquote|table|pre|hr)\b[^>]*>/i.test(s)) {
            s = s.replace(/<(script|style|iframe|object|embed|svg|form|noscript)\b[\s\S]*?<\/\1\s*>/gi, "")
                .replace(/<\/?(?:img|script|style|iframe|object|embed|link|meta|input|svg|form|noscript|html|head|body)\b[^>]*>/gi, "")
                .replace(/\s*[\r\n]+\s*/g, " ")
                .trim();
        } else {
            s = s.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
        }
        if (limit && s.length > limit) s = s.substring(0, limit).replace(/<[^>]*$/, "").replace(/&[^;\s]{0,10}$/, "") + "\u2026";
        return s;
    }

    function stripToText(html) {
        return decodeEntities(String(html || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
    }

    // ------------------------------------------------------------------------------------
    // A small, forgiving XML reader (no DOM: feeds can be many megabytes)
    // ------------------------------------------------------------------------------------
    function isNameEnd(c) {
        return c === 62 || c === 47 || c === 32 || c === 9 || c === 10 || c === 13;
    }

    /** Index of the '>' that ends a start tag, skipping '>' inside quoted attribute values. */
    function startTagEnd(src, from) {
        let quote = 0;
        for (let i = from, n = src.length; i < n; i++) {
            const c = src.charCodeAt(i);
            if (quote) { if (c === quote) quote = 0; }
            else if (c === 34 || c === 39) quote = c;
            else if (c === 62) return i;
            else if (c === 60) return -1;
        }
        return -1;
    }

    /**
     * Finds the next element called `name` at or after `from`.
     * Returns { attrs, inner, end } (inner is null for <self-closing/>) or null.
     */
    function findTag(src, name, from) {
        const open = "<" + name;
        let pos = from || 0;
        for (;;) {
            const i = src.indexOf(open, pos);
            if (i < 0) return null;
            const after = i + open.length;
            if (!isNameEnd(src.charCodeAt(after))) { pos = after; continue; }
            let gt = startTagEnd(src, after);
            if (gt < 0) gt = src.indexOf(">", after);
            if (gt < 0) return null;
            if (src.charCodeAt(gt - 1) === 47) return { attrs: src.substring(after, gt - 1), inner: null, end: gt + 1 };
            const close = "</" + name;
            let j = gt + 1;
            for (;;) {
                j = src.indexOf(close, j);
                if (j < 0) return { attrs: src.substring(after, gt), inner: src.substring(gt + 1), end: src.length };
                const c = src.charCodeAt(j + close.length);
                if (c === 62 || c === 32 || c === 9 || c === 10 || c === 13) break;
                j += close.length;
            }
            const k = src.indexOf(">", j);
            return { attrs: src.substring(after, gt), inner: src.substring(gt + 1, j), end: k < 0 ? src.length : k + 1 };
        }
    }

    function tagInner(src, name) {
        const t = findTag(src, name, 0);
        return t && t.inner ? t.inner : "";
    }

    const ATTR_RE = Object.create(null);
    function attr(attrs, name) {
        if (!attrs) return "";
        let re = ATTR_RE[name];
        if (!re) re = ATTR_RE[name] = new RegExp("(?:^|\\s)" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s\"'>]+))");
        const m = re.exec(attrs);
        if (!m) return "";
        return decodeEntities(m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[3])).trim();
    }

    /** The same for HTML, where attribute names may be written in any case. */
    const HTML_ATTR_RE = Object.create(null);
    function htmlAttr(attrs, name) {
        if (!attrs) return "";
        let re = HTML_ATTR_RE[name];
        if (!re) re = HTML_ATTR_RE[name] = new RegExp("(?:^|\\s)" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s\"'>]+))", "i");
        const m = re.exec(attrs);
        if (!m) return "";
        return decodeEntities(m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[3])).trim();
    }

    // ------------------------------------------------------------------------------------
    // Dates and durations
    // ------------------------------------------------------------------------------------
    const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
    const ZONES = {
        UT: 0, UTC: 0, GMT: 0, Z: 0, WET: 0, WEST: 60, BST: 60, IST: 60, CET: 60, MET: 60, CEST: 120, MEST: 120, EET: 120,
        EEST: 180, MSK: 180, EST: -300, EDT: -240, CST: -360, CDT: -300, MST: -420, MDT: -360, PST: -480, PDT: -420,
        AKST: -540, AKDT: -480, HST: -600, JST: 540, KST: 540, SGT: 480, HKT: 480, AWST: 480, ACST: 570, ACDT: 630,
        AEST: 600, AEDT: 660, NZST: 720, NZDT: 780
    };

    function zoneOffsetMinutes(z) {
        if (!z) return 0;
        const m = /^([+-])(\d{2}):?(\d{2})$/.exec(z);
        if (m) return (m[1] === "-" ? -1 : 1) * (parseInt(m[2], 10) * 60 + parseInt(m[3], 10));
        const named = ZONES[z.toUpperCase()];
        return named === undefined ? 0 : named;
    }

    function looseDate(s) {
        // RFC 822 style, with whatever weekday (or none): 02 Jan 2006 15:04:05 CET
        let m = /(\d{1,2})[\s.-]+([A-Za-z]{3})[A-Za-z]*\.?,?[\s.-]+(\d{2,4})(?:[\sT,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?\s*([A-Za-z]{1,5}|[+-]\d{2}:?\d{2})?/.exec(s);
        if (m && MONTHS[m[2].toLowerCase()] !== undefined) {
            let year = parseInt(m[3], 10);
            if (year < 100) year += year < 70 ? 2000 : 1900;
            const t = Date.UTC(year, MONTHS[m[2].toLowerCase()], parseInt(m[1], 10),
                parseInt(m[4] || "0", 10), parseInt(m[5] || "0", 10), parseInt(m[6] || "0", 10));
            return t - zoneOffsetMinutes(m[7]) * 60000;
        }
        // ISO style with a space instead of "T", or with a named zone
        m = /(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?\s*(Z|[A-Za-z]{2,5}|[+-]\d{2}:?\d{2})?/.exec(s);
        if (m) {
            const t = Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10),
                parseInt(m[4] || "0", 10), parseInt(m[5] || "0", 10), parseInt(m[6] || "0", 10));
            return t - zoneOffsetMinutes(m[7]) * 60000;
        }
        return NaN;
    }

    /** Publication date text -> unix seconds, or 0 when it cannot be read. */
    function parseDate(text) {
        const s = String(text || "").replace(/\s+/g, " ").trim();
        if (!s) return 0;
        let t = Date.parse(s);
        if (isNaN(t)) t = looseDate(s);
        if (isNaN(t) || t <= 0 || t > 32503680000000) return 0;       // nothing before 1970 or after 3000
        return Math.floor(t / 1000);
    }

    /** <itunes:duration> in any of its many spellings -> whole seconds, or 0. */
    function parseDuration(text) {
        const s = String(text || "").trim();
        if (!s) return 0;
        let seconds = NaN;
        if (/^\d+(?:\.\d+)?$/.test(s)) {
            seconds = parseFloat(s);
            if (seconds > 172800 && s.indexOf(".") < 0) seconds = seconds / 1000;     // milliseconds in disguise
        } else if (/^\d+(?::\d+){1,2}(?:\.\d+)?$/.test(s)) {
            const parts = s.split(":");
            seconds = 0;
            for (let i = 0; i < parts.length; i++) seconds = seconds * 60 + parseFloat(parts[i]);
        } else {
            const h = /(\d+(?:\.\d+)?)\s*h/i.exec(s);
            const m = /(\d+(?:\.\d+)?)\s*m(?!s)/i.exec(s);
            const sec = /(\d+(?:\.\d+)?)\s*s/i.exec(s);
            if (h || m || sec) seconds = (h ? parseFloat(h[1]) * 3600 : 0) + (m ? parseFloat(m[1]) * 60 : 0) + (sec ? parseFloat(sec[1]) : 0);
        }
        if (!isFinite(seconds) || seconds <= 0 || seconds > 2592000) return 0;
        return Math.round(seconds);
    }

    /** Podlove "normal play time" (1:02:03.400, 62:03, 3723.4) -> seconds as a number. */
    function parseNpt(text) {
        const s = String(text || "").trim();
        if (!/^\d+(?::\d+){0,2}(?:\.\d+)?$/.test(s)) return NaN;
        const parts = s.split(":");
        let seconds = 0;
        for (let i = 0; i < parts.length; i++) seconds = seconds * 60 + parseFloat(parts[i]);
        return seconds;
    }

    // ------------------------------------------------------------------------------------
    // Media classification
    // ------------------------------------------------------------------------------------
    const AUDIO_EXT = { mp3: 1, m4a: 1, m4b: 1, aac: 1, ogg: 1, oga: 1, opus: 1, wav: 1, flac: 1, mp4a: 1, weba: 1, mka: 1, aif: 1, aiff: 1, wma: 1 };
    const VIDEO_EXT = { mp4: 1, m4v: 1, mov: 1, webm: 1, mkv: 1, ogv: 1, avi: 1, "3gp": 1, mpg: 1, mpeg: 1, wmv: 1, flv: 1 };
    const NOT_MEDIA_EXT = { pdf: 1, jpg: 1, jpeg: 1, png: 1, gif: 1, webp: 1, svg: 1, html: 1, htm: 1, txt: 1, zip: 1, epub: 1, doc: 1, docx: 1, json: 1, xml: 1, vtt: 1, srt: 1 };

    function urlExtension(url) {
        const path = String(url || "").split(/[?#]/)[0];
        const m = /\.([A-Za-z0-9]{2,5})$/.exec(path);
        return m ? m[1].toLowerCase() : "";
    }

    /**
     * Decides whether an enclosure is playable.
     * Returns { kind: "audio" | "video" | "hls", container, label } or null.
     */
    function classifyMedia(url, type, lenient) {
        const t = String(type || "").toLowerCase().split(";")[0].trim();
        const ext = urlExtension(url);
        if (ext === "m3u8" || t === "application/x-mpegurl" || t === "application/vnd.apple.mpegurl" || t === "audio/mpegurl" || t === "audio/x-mpegurl")
            return { kind: "hls", container: "application/vnd.apple.mpegurl", label: "HLS" };

        let kind;
        if (t.indexOf("audio/") === 0 || t === "application/ogg") kind = "audio";
        else if (t.indexOf("video/") === 0) kind = "video";
        else if (t && t !== "application/octet-stream" && t !== "binary/octet-stream") return null;   // image/*, application/pdf, text/html ...
        else if (AUDIO_EXT[ext]) kind = "audio";
        else if (VIDEO_EXT[ext]) kind = "video";
        else if (lenient && !NOT_MEDIA_EXT[ext]) kind = "audio";
        else return null;

        if (kind === "video") {
            if (t === "video/webm" || (t.indexOf("video/") !== 0 && ext === "webm")) return { kind: kind, container: "video/webm", label: "WebM video" };
            if (t === "video/x-matroska" || ext === "mkv") return { kind: kind, container: "video/x-matroska", label: "MKV video" };
            if (t === "video/quicktime" || ext === "mov") return { kind: kind, container: "video/quicktime", label: "MOV video" };
            return { kind: kind, container: "video/mp4", label: "MP4 video" };
        }
        if (/^audio\/(?:mp4|x-m4a|m4a|aac|aacp|x-aac|mp4a-latm|x-m4b)$/.test(t) || (t.indexOf("audio/") !== 0 && /^(?:m4a|m4b|aac|mp4a)$/.test(ext)))
            return { kind: kind, container: "audio/mp4", label: "AAC" };
        if (/^(?:audio\/(?:ogg|opus|vorbis|x-ogg)|application\/ogg)$/.test(t) || (t.indexOf("audio/") !== 0 && /^(?:ogg|oga|opus)$/.test(ext)))
            return { kind: kind, container: "audio/ogg", label: "Ogg" };
        if (t === "audio/webm" || (t.indexOf("audio/") !== 0 && ext === "weba")) return { kind: kind, container: "audio/webm", label: "WebM" };
        if (/^audio\/(?:wav|x-wav|wave)$/.test(t) || (t.indexOf("audio/") !== 0 && ext === "wav")) return { kind: kind, container: "audio/wav", label: "WAV" };
        if (/^audio\/(?:flac|x-flac)$/.test(t) || (t.indexOf("audio/") !== 0 && ext === "flac")) return { kind: kind, container: "audio/flac", label: "FLAC" };
        return { kind: kind, container: "audio/mp3", label: "MP3" };
    }

    // ------------------------------------------------------------------------------------
    // HTTP
    // ------------------------------------------------------------------------------------
    function httpGet(url, headers) {
        try {
            return http.GET(url, headers || {}, false);
        } catch (e) {
            throw new ScriptException("Couldn't reach " + (hostOf(url) || "the server") + " (" + (e && e.message ? e.message : e) + ")");
        }
    }

    /** GET + JSON.parse. Returns null on any failure; callers treat that as "no results". */
    function getJson(url) {
        try {
            const resp = http.GET(url, { Accept: "application/json" }, false);
            if (!resp || !resp.isOk || !resp.body) {
                note("HTTP " + (resp ? resp.code : "?") + " from " + hostOf(url));
                return null;
            }
            return JSON.parse(resp.body);
        } catch (e) {
            note("Request to " + hostOf(url) + " failed: " + (e && e.message ? e.message : e));
            return null;
        }
    }

    // ------------------------------------------------------------------------------------
    // Feeds
    // ------------------------------------------------------------------------------------
    // Feeds are free to bind the usual namespaces to unusual prefixes (xmlns:it="...itunes...").
    // These are the namespaces this plugin reads, keyed by the prefix nearly everyone uses.
    const NAMESPACES = [
        ["itunes", /^https?:\/\/www\.itunes\.com\/dtds\/podcast-1\.0\.dtd\/?$/i],
        ["content", /^https?:\/\/purl\.org\/rss\/1\.0\/modules\/content\/?$/i],
        ["media", /^https?:\/\/search\.yahoo\.com\/mrss\/?$/i],
        ["podcast", /^https?:\/\/(?:podcastindex\.org\/namespace\/1\.0|github\.com\/Podcastindex-org\/podcast-namespace\/blob\/main\/docs\/1\.0\.md)\/?$/i],
        ["psc", /^https?:\/\/podlove\.org\/simple-chapters\/?$/i],
        ["atom", /^https?:\/\/www\.w3\.org\/2005\/Atom\/?$/i],
        ["dc", /^https?:\/\/purl\.org\/dc\/elements\/1\.1\/?$/i]
    ];

    function tagNames(ns) {
        return {
            itunesImage: ns.itunes + ":image", itunesTitle: ns.itunes + ":title", itunesDuration: ns.itunes + ":duration",
            itunesSummary: ns.itunes + ":summary", itunesSubtitle: ns.itunes + ":subtitle", itunesAuthor: ns.itunes + ":author",
            itunesOwner: ns.itunes + ":owner", contentEncoded: ns.content + ":encoded", mediaContent: ns.media + ":content",
            mediaThumbnail: ns.media + ":thumbnail", podcastChapters: ns.podcast + ":chapters",
            podcastTranscript: ns.podcast + ":transcript", podcastFunding: ns.podcast + ":funding",
            podcastPrefix: ns.podcast, pscChapter: ns.psc + ":chapter", atomLink: ns.atom + ":link", dcDate: ns.dc + ":date"
        };
    }
    const DEFAULT_NAMES = tagNames({ itunes: "itunes", content: "content", media: "media", podcast: "podcast", psc: "psc", atom: "atom", dc: "dc" });

    /** Works out which prefixes this document uses; returns DEFAULT_NAMES unless it is unusual. */
    function namesFor(xml) {
        const head = xml.length > 8000 ? xml.substring(0, 8000) : xml;
        if (head.indexOf("xmlns:") < 0) return DEFAULT_NAMES;
        const declared = {};
        const re = /\sxmlns:([A-Za-z_][\w.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
        let m;
        while ((m = re.exec(head)) !== null) {
            const uri = (m[2] !== undefined ? m[2] : m[3]).trim();
            for (let i = 0; i < NAMESPACES.length; i++) {
                if (!NAMESPACES[i][1].test(uri)) continue;
                const key = NAMESPACES[i][0];
                (declared[key] || (declared[key] = [])).push(m[1]);
            }
        }
        const ns = {};
        let unusual = false;
        for (let i = 0; i < NAMESPACES.length; i++) {
            const key = NAMESPACES[i][0];
            const list = declared[key];
            ns[key] = (!list || list.indexOf(key) >= 0) ? key : list[0];
            if (ns[key] !== key) unusual = true;
        }
        return unusual ? tagNames(ns) : DEFAULT_NAMES;
    }

    function escapeRegExp(text) {
        return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    const RSS_SCAN = /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<item(?=[\s>])|<\/item\s*>|<pubDate\s*>\s*(?:<!\[CDATA\[\s*)?([^<\]]*)|<dc:date\s*>\s*(?:<!\[CDATA\[\s*)?([^<\]]*)/g;
    const ATOM_SCAN = /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<entry(?=[\s>])|<\/entry\s*>|<published\s*>\s*([^<]*)|<updated\s*>\s*([^<]*)/g;

    /**
     * A downloaded feed. Episodes are located up front (cheap) and parsed one at a time on
     * demand, so a show with thousands of episodes costs about the same as one with ten.
     */
    function Feed(url, xml) {
        this.url = url;
        this.xml = xml;
        const root = /<(?![?!])([A-Za-z][\w.-]*:)?([A-Za-z][\w.-]*)/.exec(xml.length > 20000 ? xml.substring(0, 20000) : xml);
        this.atom = !!root && root[2].toLowerCase() === "feed";

        this.names = namesFor(xml);

        const starts = [], ends = [], dates = [];
        let re = this.atom ? ATOM_SCAN : RSS_SCAN;
        if (!this.atom && this.names.dcDate !== "dc:date") re = new RegExp(RSS_SCAN.source.replace("dc:date", escapeRegExp(this.names.dcDate)), "g");
        re.lastIndex = 0;
        let m, open = -1, primary = "", secondary = "";
        while ((m = re.exec(xml)) !== null) {
            const c1 = xml.charCodeAt(m.index + 1);
            if (c1 === 33) continue;                                   // CDATA or comment: skipped whole
            if (c1 === 47) {                                           // </item>
                if (open >= 0) {
                    starts.push(open); ends.push(re.lastIndex); dates.push(parseDate(primary || secondary));
                    open = -1;
                }
            } else if (m[1] !== undefined) { if (open >= 0 && !primary) primary = m[1]; }
            else if (m[2] !== undefined) { if (open >= 0 && !secondary) secondary = m[2]; }
            else if (open < 0) { open = m.index; primary = ""; secondary = ""; }
        }
        this.starts = starts;
        this.ends = ends;
        this.dates = dates;
        this.count = starts.length;
        this.order = newestFirst(dates);

        // Channel-level fields live outside the items: before the first, or (rarely) after the last.
        const head = this.count ? xml.substring(0, starts[0]) : xml;
        const tail = this.count ? xml.substring(ends[this.count - 1]) : "";
        const meta = readChannel(head, tail, this.atom, url, this.names);
        this.title = meta.title;
        this.description = meta.description;
        this.link = meta.link;
        this.image = meta.image;
        this.author = meta.author;
        this.funding = meta.funding;
        this.next = meta.next;
    }

    /** Returns item indexes ordered newest first, or null when the feed already is. */
    function newestFirst(dates) {
        const n = dates.length;
        let prev = Infinity, sorted = true;
        for (let i = 0; i < n; i++) {
            const d = dates[i];
            if (d > 0) { if (d > prev) { sorted = false; break; } prev = d; }
        }
        if (sorted) return null;
        const eff = new Array(n);
        let last = 0;
        for (let i = 0; i < n; i++) { if (dates[i] > 0) last = dates[i]; eff[i] = last; }
        last = 0;
        for (let i = n - 1; i >= 0; i--) { if (eff[i] > 0) last = eff[i]; else eff[i] = last; }
        const idx = new Array(n);
        for (let i = 0; i < n; i++) idx[i] = i;
        idx.sort(function (a, b) { return (eff[b] - eff[a]) || (a - b); });
        return idx;
    }

    function readChannel(head, tail, atom, feedUrl, names) {
        let imageBlock = "";
        // Blocks that have their own <title>/<link>/<url> and would be mistaken for the show's.
        const nested = new RegExp("<(image|textInput|textinput|author|contributor|" + escapeRegExp(names.itunesOwner) + "|" +
            escapeRegExp(names.podcastPrefix) + ":(?:liveItem|podroll|value))(?=[\\s>])[\\s\\S]*?<\\/\\1\\s*>", "g");
        const strip = function (text) {
            return text.replace(nested, function (block, name) {
                if (name === "image" && !imageBlock) imageBlock = block;
                return "";
            });
        };
        const authorBlock = atom ? tagInner(head, "author") : "";
        const h = strip(head), t = tail ? strip(tail) : "";
        const first = function (name) { return tagInner(h, name) || (t ? tagInner(t, name) : ""); };
        const firstTag = function (name) { return findTag(h, name, 0) || (t ? findTag(t, name, 0) : null); };

        const meta = { title: "", description: "", link: "", image: "", author: "", funding: null, next: "" };
        meta.title = own(plainText(first("title")) || plainText(first(names.itunesTitle)));
        meta.description = own(richText(first("description") || first(names.itunesSummary) || first("subtitle") || first(names.itunesSubtitle), MAX_DESCRIPTION));
        meta.author = own(plainText(first(names.itunesAuthor)) || (atom ? plainText(tagInner(authorBlock, "name")) : ""));

        // Website link: <link>text</link> in RSS, <link rel="alternate" href> in Atom.
        const both = h + t;
        let pos = 0, tag;
        while ((tag = findTag(both, "link", pos))) {
            pos = tag.end;
            const text = tag.inner ? plainText(tag.inner) : "";
            const rel = attr(tag.attrs, "rel").toLowerCase();
            const href = text || ((!rel || rel === "alternate") ? attr(tag.attrs, "href") : "");
            if (href) { meta.link = own(absoluteUrl(href, feedUrl)); break; }
        }

        // Artwork
        const itunesImage = firstTag(names.itunesImage);
        let image = itunesImage ? (attr(itunesImage.attrs, "href") || attr(itunesImage.attrs, "url") || plainText(itunesImage.inner || "")) : "";
        if (!image && imageBlock) image = plainText(tagInner(imageBlock, "url"));
        if (!image) { const mt = firstTag(names.mediaThumbnail); if (mt) image = attr(mt.attrs, "url"); }
        if (!image && atom) image = plainText(first("logo")) || plainText(first("icon"));
        meta.image = own(absoluteUrl(image, feedUrl));

        const funding = firstTag(names.podcastFunding);
        if (funding) {
            const fu = absoluteUrl(attr(funding.attrs, "url"), feedUrl);
            if (fu) meta.funding = { url: own(fu), label: own(plainText(funding.inner || "")) };
        }

        // RFC 5005 paged feeds: <atom:link rel="next" href="...">
        const linkRe = /<(?:[\w.-]+:)?link\b([^>]*)>/g;
        let lm;
        while ((lm = linkRe.exec(both)) !== null) {
            if (attr(lm[1], "rel").toLowerCase() === "next") {
                const nx = absoluteUrl(attr(lm[1], "href"), feedUrl);
                if (nx && nx !== feedUrl) { meta.next = own(nx); break; }
            }
        }
        return meta;
    }

    function pickMedia(chunk, names) {
        let pos = 0, t;
        while ((t = findTag(chunk, "enclosure", pos))) {
            pos = t.end;
            const url = attr(t.attrs, "url") || attr(t.attrs, "href");
            if (!url) continue;
            const type = attr(t.attrs, "type");
            const media = classifyMedia(url, type, true);
            if (media) return { url: url, length: toInt(attr(t.attrs, "length")), duration: 0, media: media };
        }
        const linkTags = ["link", names.atomLink];
        for (let n = 0; n < linkTags.length; n++) {
            pos = 0;
            while ((t = findTag(chunk, linkTags[n], pos))) {
                pos = t.end;
                if (attr(t.attrs, "rel").toLowerCase() !== "enclosure") continue;
                const url = attr(t.attrs, "href");
                if (!url) continue;
                const media = classifyMedia(url, attr(t.attrs, "type"), true);
                if (media) return { url: url, length: toInt(attr(t.attrs, "length")), duration: 0, media: media };
            }
        }
        pos = 0;
        while ((t = findTag(chunk, names.mediaContent, pos))) {
            pos = t.end;
            const url = attr(t.attrs, "url");
            const medium = attr(t.attrs, "medium").toLowerCase();
            if (!url || medium === "image") continue;
            const media = classifyMedia(url, attr(t.attrs, "type"), medium === "audio" || medium === "video");
            if (media) return { url: url, length: toInt(attr(t.attrs, "fileSize")), duration: parseDuration(attr(t.attrs, "duration")), media: media };
        }
        return null;
    }

    // Titles that say nothing on their own ("Episode 12", "Trailer"). Grayjay's Subscriptions tab
    // merges items that share a name and a date range, whichever channel they are from, so
    // these get the show's name in front to stop one show's "Trailer" hiding another's.
    const GENERIC_TITLE = /^(?:(?:episode|ep|part|pt|chapter|show|session|week|day|volume|vol|issue|number|no|nr|#)\.?\s*#?\d+[a-z]?|#?\d+|trailer|teaser|bonus|bonus episode|intro|introduction|welcome|preview|announcement|update|coming soon|untitled episode|season \d+ trailer|s\d+\s*e\d+)$/i;

    Feed.prototype.titleOf = function (chunk) {
        return plainText(tagInner(chunk, "title")) || plainText(tagInner(chunk, this.names.itunesTitle)) || "Untitled episode";
    };

    /**
     * How often each episode title occurs in this feed, and on which days. A show that reuses
     * one title ("Morning Briefing") would otherwise lose episodes to the same merging.
     */
    Feed.prototype.titleStats = function () {
        if (this.stats) return this.stats;
        const titles = new Map(), days = new Map();
        for (let i = 0; i < this.count; i++) {
            const key = this.titleOf(this.xml.substring(this.starts[i], this.ends[i])).toLowerCase();
            titles.set(key, (titles.get(key) || 0) + 1);
            if (this.dates[i] > 0) {
                const dayKey = key + "|" + Math.floor(this.dates[i] / 86400);
                days.set(dayKey, (days.get(dayKey) || 0) + 1);
            }
        }
        // Only repeated titles need remembering.
        titles.forEach(function (n, key) { if (n < 2) titles.delete(key); });
        days.forEach(function (n, key) { if (n < 2) days.delete(key); });
        this.stats = { titles: titles, days: days };
        return this.stats;
    };

    /**
     * Parses item number `i` (document order). `full` adds the slower parts (show notes,
     * transcripts, inline chapters). Returns null for items with nothing to play.
     */
    Feed.prototype.item = function (i, full) {
        if (i < 0 || i >= this.count) return null;
        const chunk = this.xml.substring(this.starts[i], this.ends[i]);
        const names = this.names;
        const picked = pickMedia(chunk, names);
        if (!picked) return null;
        const mediaUrl = absoluteUrl(picked.url, this.url);
        if (!mediaUrl) return null;

        const guidTag = findTag(chunk, this.atom ? "id" : "guid", 0);
        const guid = (guidTag && guidTag.inner ? xmlText(guidTag.inner).trim() : "") || mediaUrl;
        const chaptersTag = findTag(chunk, names.podcastChapters, 0);
        const chaptersUrl = chaptersTag ? absoluteUrl(attr(chaptersTag.attrs, "url"), this.url) : "";
        const pscAt = chunk.indexOf("<" + names.pscChapter);

        const it = {
            index: i,
            guid: guid,
            date: this.dates[i],
            mediaUrl: mediaUrl,
            mediaLength: picked.length,
            media: picked.media,
            chaptersUrl: chaptersUrl,
            hasChapters: !!chaptersUrl || pscAt >= 0
        };
        if (!full) return it;

        it.title = this.titleOf(chunk);
        it.generic = GENERIC_TITLE.test(it.title);
        if (it.date > 0) {
            const stats = this.titleStats();
            const key = it.title.toLowerCase();
            if (stats.titles.has(key)) {
                const iso = new Date(it.date * 1000).toISOString();
                const sameDay = stats.days.has(key + "|" + Math.floor(it.date / 86400));
                it.title += " (" + iso.substring(0, 10) + (sameDay ? " " + iso.substring(11, 16) : "") + ")";
            }
        }
        it.duration = parseDuration(plainText(tagInner(chunk, names.itunesDuration))) || picked.duration || 0;

        // Episode page
        let link = "", pos = 0, t;
        while ((t = findTag(chunk, "link", pos))) {
            pos = t.end;
            const text = t.inner ? plainText(t.inner) : "";
            const rel = attr(t.attrs, "rel").toLowerCase();
            link = text || ((!rel || rel === "alternate") ? attr(t.attrs, "href") : "");
            if (link) break;
        }
        link = absoluteUrl(link, this.url);
        if (!link && guidTag && /^https?:\/\//i.test(guid) && attr(guidTag.attrs, "isPermaLink").toLowerCase() !== "false" && guid !== mediaUrl) link = guid;
        it.link = link;

        // Artwork
        const img = findTag(chunk, names.itunesImage, 0);
        let image = img ? (attr(img.attrs, "href") || attr(img.attrs, "url") || plainText(img.inner || "")) : "";
        if (!image) { const mt = findTag(chunk, names.mediaThumbnail, 0); if (mt) image = attr(mt.attrs, "url"); }
        it.image = absoluteUrl(image, this.url);

        // Show notes: the longest of the candidates, as podcast apps do.
        let best = "";
        const candidates = this.atom ? ["content", "summary", names.itunesSummary] : [names.contentEncoded, "description", names.itunesSummary, names.itunesSubtitle];
        for (let c = 0; c < candidates.length; c++) {
            const raw = tagInner(chunk, candidates[c]);
            if (raw.length > best.length) best = raw;
        }
        it.description = richText(best, MAX_DESCRIPTION);

        // Transcripts Grayjay can show as subtitles (WebVTT or SubRip)
        it.transcripts = [];
        pos = 0;
        while ((t = findTag(chunk, names.podcastTranscript, pos))) {
            pos = t.end;
            const turl = absoluteUrl(attr(t.attrs, "url"), this.url);
            const ttype = attr(t.attrs, "type").toLowerCase().split(";")[0].trim();
            let format = "";
            if (ttype === "text/vtt") format = "text/vtt";
            else if (ttype === "application/srt" || ttype === "application/x-subrip" || ttype === "text/srt") format = "application/x-subrip";
            if (!turl || !format) continue;
            const lang = attr(t.attrs, "language");
            let replaced = false;
            for (let k = 0; k < it.transcripts.length; k++) {
                if (it.transcripts[k].language === lang) {
                    if (format === "text/vtt" && it.transcripts[k].format !== "text/vtt") it.transcripts[k] = { url: turl, format: format, language: lang };
                    replaced = true;
                }
            }
            if (!replaced) it.transcripts.push({ url: turl, format: format, language: lang });
        }

        // Podlove Simple Chapters, inline
        it.psc = null;
        if (pscAt >= 0) {
            const list = [];
            const re = new RegExp("<" + escapeRegExp(names.pscChapter) + "(?=[\\s/>])([^>]*)>", "g");
            let cm;
            while ((cm = re.exec(chunk)) !== null) {
                const start = parseNpt(attr(cm[1], "start"));
                if (isFinite(start)) list.push({ start: start, title: attr(cm[1], "title") });
            }
            if (list.length) it.psc = list;
        }
        return it;
    };

    /** Position of an item within the newest-first ordering -> its document index. */
    Feed.prototype.indexAt = function (position) {
        return this.order ? this.order[position] : position;
    };

    /** Finds a playable episode by its GUID. Returns a fully parsed item or null. */
    Feed.prototype.findByGuid = function (guid) {
        if (!guid) return null;
        const xml = this.xml;
        // Fast path: look for the GUID in the forms it is normally written in, then check the
        // item around each hit. (Searching for the bare text would match "12" all over a feed.)
        const escaped = guid.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        const needles = [">" + escaped + "<", "[CDATA[" + guid + "]]", "\"" + escaped + "\"", "'" + escaped + "'"];
        if (escaped !== guid) needles.push(">" + guid + "<");
        for (let n = 0; n < needles.length; n++) {
            let p = xml.indexOf(needles[n]);
            let tries = 0;
            while (p >= 0 && tries++ < 40) {
                const i = this.indexContaining(p);
                let nextFrom = p + needles[n].length;
                if (i >= 0) {
                    const light = this.item(i, false);
                    if (light && light.guid === guid) return this.item(i, true);
                    nextFrom = this.ends[i];
                }
                p = xml.indexOf(needles[n], nextFrom);
            }
        }
        // Slow path: GUIDs written with character references, CDATA, odd whitespace ...
        for (let i = 0; i < this.count; i++) {
            const light = this.item(i, false);
            if (light && light.guid === guid) return this.item(i, true);
        }
        return null;
    };

    /** Index of the item whose text contains character offset p, or -1. */
    Feed.prototype.indexContaining = function (p) {
        let lo = 0, hi = this.count - 1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (p < this.starts[mid]) hi = mid - 1;
            else if (p >= this.ends[mid]) lo = mid + 1;
            else return mid;
        }
        return -1;
    };

    function looksLikeFeed(body) {
        const head = body.length > 16000 ? body.substring(0, 16000) : body;
        return /<(?:rss|feed|rdf:RDF)[\s>]/i.test(head) || (/<channel[\s>]/i.test(head) && body.indexOf("<item") >= 0);
    }

    /** Looks for <link rel="alternate" type="application/rss+xml" href="..."> in a web page. */
    function discoverFeed(html, pageUrl) {
        const head = html.length > 300000 ? html.substring(0, 300000) : html;
        const re = /<link\b([^>]*)>/gi;
        let m, atomCandidate = "";
        while ((m = re.exec(head)) !== null) {
            const rel = htmlAttr(m[1], "rel").toLowerCase();
            if (rel.split(/\s+/).indexOf("alternate") < 0) continue;
            const type = htmlAttr(m[1], "type").toLowerCase();
            const href = absoluteUrl(htmlAttr(m[1], "href"), pageUrl);
            if (!href) continue;
            if (type === "application/rss+xml") return own(href);
            if (type === "application/atom+xml" && !atomCandidate) atomCandidate = own(href);
        }
        return atomCandidate;
    }

    function feedError(url, code) {
        const host = hostOf(url) || "the podcast's host";
        if (code === 404 || code === 410) return new ScriptException("Feed not found on " + host + " (HTTP " + code + "). The podcast may have moved.");
        if (code === 401 || code === 403) return new ScriptException(host + " refused the request (HTTP " + code + "). The feed may be private or need a login.");
        if (code === 408) return new ScriptException(host + " took too long to answer.");
        if (code === 429) return new ScriptException(host + " is rate-limiting requests (HTTP 429). Try again later.");
        return new ScriptException(host + " returned HTTP " + code + " for the feed.");
    }

    function purgeFeedCache() {
        const now = Date.now();
        feedCache.forEach(function (entry, key) {
            if (now - entry.time >= FEED_TTL_MS) feedCache.delete(key);
        });
        if (feedAliases.size > 50) feedAliases.clear();
    }

    function rememberFeed(feed) {
        if (feed.xml.length > FEED_CACHE_MAX_CHARS) return;
        feedCache.delete(feed.url);
        feedCache.set(feed.url, { feed: feed, time: Date.now() });
        let total = 0;
        feedCache.forEach(function (entry) { total += entry.feed.xml.length; });
        while (feedCache.size > 1 && (feedCache.size > FEED_CACHE_MAX_ENTRIES || total > FEED_CACHE_MAX_CHARS)) {
            const oldest = feedCache.keys().next().value;
            total -= feedCache.get(oldest).feed.xml.length;
            feedCache.delete(oldest);
        }
    }

    // Grayjay decodes a response as UTF-8 unless the server's headers name another charset. A feed that
    // only says so inside the document (<?xml version="1.0" encoding="ISO-8859-1"?>) therefore arrives
    // with every accented letter turned into U+FFFD. When that has visibly happened, the feed is
    // fetched once more as raw bytes and decoded here. Any doubt, and the text is left as it came.
    const XML_ENCODING = /^\s*<\?xml\b[^>]*?\bencoding\s*=\s*["']\s*([A-Za-z0-9._:-]+)/i;
    const LATIN9 = { 164: 8364, 166: 352, 168: 353, 180: 381, 184: 382, 188: 338, 189: 339, 190: 376 };

    function singleByteTable(label) {
        const name = label.toLowerCase().replace(/[^a-z0-9]/g, "");
        const table = [];
        for (let i = 0; i < 256; i++) table.push(i);
        if (/^(?:iso88591|isoir100|latin1|l1|cp819|ibm819|windows1252|cp1252|xcp1252|ansix341968|usascii|ascii)$/.test(name)) {
            for (let i = 0; i < 32; i++) if (CP1252[i]) table[128 + i] = CP1252[i];      // what browsers do with "ISO-8859-1"
            return table;
        }
        if (/^(?:iso885915|latin9|l9)$/.test(name)) {
            for (const k in LATIN9) table[k] = LATIN9[k];
            return table;
        }
        return null;
    }

    function isUtf8(bytes, n) {
        for (let i = 0; i < n;) {
            const b = bytes[i] & 255;
            let more;
            if (b < 0x80) { i++; continue; }
            else if (b >= 0xC2 && b <= 0xDF) more = 1;
            else if (b >= 0xE0 && b <= 0xEF) more = 2;
            else if (b >= 0xF0 && b <= 0xF4) more = 3;
            else return false;
            for (let k = 1; k <= more; k++) if (i + k >= n || ((bytes[i + k] & 255) & 0xC0) !== 0x80) return false;
            i += more + 1;
        }
        return true;
    }

    function repairEncoding(body, feedUrl) {
        if (body.indexOf("\uFFFD") < 0) return body;
        const declared = XML_ENCODING.exec(body.length > 400 ? body.substring(0, 400) : body);
        const table = declared ? singleByteTable(declared[1]) : null;
        if (!table) return body;
        try {
            const resp = http.GET(feedUrl, { Accept: FEED_ACCEPT }, false, true);
            const bytes = resp && resp.isOk ? resp.body : null;
            const n = bytes && typeof bytes !== "string" && bytes.length > 0 ? bytes.length : 0;
            if (!n || isUtf8(bytes, n)) return body;               // really UTF-8 (the declaration is wrong): keep it
            const parts = [];
            const STEP = 8192;
            for (let at = 0; at < n; at += STEP) {
                const end = Math.min(n, at + STEP);
                const codes = new Array(end - at);
                for (let i = at; i < end; i++) codes[i - at] = table[bytes[i] & 255];
                parts.push(String.fromCharCode.apply(null, codes));
            }
            const text = parts.join("");
            return looksLikeFeed(text) ? text : body;
        } catch (e) {
            note("Couldn't re-read " + hostOf(feedUrl) + " as " + declared[1] + ": " + (e && e.message ? e.message : e));
            return body;
        }
    }

    /** Downloads and parses a feed (or reuses a recent download). Throws ScriptException. */
    function loadFeed(feedUrl, discovered) {
        purgeFeedCache();
        const canonical = feedAliases.get(feedUrl) || feedUrl;
        const hit = feedCache.get(canonical);
        if (hit) return hit.feed;

        const resp = httpGet(feedUrl, { Accept: FEED_ACCEPT });
        if (!resp || !resp.isOk) throw feedError(feedUrl, resp ? resp.code : 0);
        let body = resp.body || "";
        if (body.charCodeAt(0) === 0xFEFF) body = body.substring(1);
        body = repairEncoding(body, feedUrl);

        if (!looksLikeFeed(body)) {
            if (!discovered && /<!doctype\s+html|<html[\s>]/i.test(body.substring(0, 4000))) {
                const found = discoverFeed(body, feedUrl);
                if (found && found !== feedUrl) {
                    const feed = loadFeed(found, true);
                    feedAliases.set(feedUrl, feed.url);
                    return feed;
                }
                throw new ScriptException("That page on " + hostOf(feedUrl) + " doesn't link to a podcast feed.");
            }
            throw new ScriptException(hostOf(feedUrl) + " didn't return a podcast feed.");
        }
        const feed = new Feed(feedUrl, body);
        rememberFeed(feed);
        return feed;
    }

    // ------------------------------------------------------------------------------------
    // Feed -> Grayjay objects
    // ------------------------------------------------------------------------------------

    /** The few facts about a show that every one of its episodes carries. */
    function showOf(feed, fallbackTitle) {
        return {
            url: feed.url,
            title: feed.title || fallbackTitle || hostOf(feed.url) || "Podcast",
            image: feed.image || ""
        };
    }

    function authorLink(show) {
        return new PlatformAuthorLink(new PlatformID(PLATFORM, show.url, config.id), show.title, channelUrl(show.url), show.image || "");
    }

    function mediaDescriptor(media, url, duration, length) {
        let bitrate = 0;
        if (duration > 0 && length > 0) {
            const bps = Math.round(length * 8 / duration);
            if (bps >= 16000 && bps <= 50000000) bitrate = bps;
        }
        if (media.kind === "hls")
            return new VideoSourceDescriptor([new HLSSource({ name: "HLS", url: url, duration: duration })]);
        if (media.kind === "video")
            return new VideoSourceDescriptor([new VideoUrlSource({
                name: media.label, container: media.container, codec: "", width: 0, height: 0,
                bitrate: bitrate, duration: duration, url: url
            })]);
        return new UnMuxVideoSourceDescriptor([], [new AudioUrlSource({
            name: media.label, container: media.container, codec: "", bitrate: bitrate,
            duration: duration, url: url, language: Language.UNKNOWN
        })]);
    }

    /** A fully parsed feed item -> an object Grayjay can list and play without asking again. */
    function episodeDetails(show, it) {
        const image = it.image || show.image;
        const subtitles = [];
        for (let i = 0; i < it.transcripts.length; i++) {
            const tr = it.transcripts[i];
            const entry = { name: own(tr.language ? "Transcript (" + tr.language + ")" : "Transcript"), url: own(tr.url), format: tr.format };
            if (tr.language) entry.language = own(tr.language);
            subtitles.push(entry);
        }
        const details = {
            id: new PlatformID(PLATFORM, own(show.url + "#" + it.guid), config.id),
            name: own(it.generic ? show.title + ": " + it.title : it.title),
            thumbnails: new Thumbnails(image ? [new Thumbnail(own(image), 0)] : []),
            author: authorLink(show),
            datetime: it.date,
            duration: it.duration,
            viewCount: -1,
            url: own(episodeUrl(show.url, it.guid, it.hasChapters)),
            isLive: false,
            description: own(it.description),
            video: mediaDescriptor(it.media, own(it.mediaUrl), it.duration, it.mediaLength),
            subtitles: subtitles
        };
        if (it.link) details.shareUrl = own(it.link);
        return new PlatformVideoDetails(details);
    }

    function channelOf(feed, requestedUrl, fallbackTitle) {
        const show = showOf(feed, fallbackTitle);
        const url = channelUrl(feed.url);
        const links = {};
        if (feed.link) links["Website"] = feed.link;
        links["RSS feed"] = feed.url;
        if (feed.funding) links[feed.funding.label && feed.funding.label.length <= 40 ? feed.funding.label : "Support the show"] = feed.funding.url;
        let description = feed.description || "";
        if (feed.author && feed.author !== show.title) description = (description ? description + "\n\n" : "") + "By " + feed.author;
        return new PlatformChannel({
            id: new PlatformID(PLATFORM, feed.url, config.id),
            name: show.title,
            thumbnail: show.image || "",
            banner: show.image || "",
            subscribers: 0,
            description: description,
            url: url,
            urlAlternatives: (requestedUrl && requestedUrl !== url && !/\s/.test(requestedUrl)) ? [url, requestedUrl] : [url],
            links: links
        });
    }

    /**
     * Pages through a feed. It deliberately holds no reference to the feed text: Grayjay
     * keeps one pager alive per subscription, so each page re-reads the feed from the
     * short-lived cache (or the network) instead.
     */
    class FeedPager extends ContentPager {
        constructor(feed, query) {
            super([], false, {});
            this.show = showOf(feed);
            this.pageUrl = feed.url;        // differs from show.url only inside paged (RFC 5005) feeds
            this.position = 0;
            this.anchorGuid = null;         // last playable episode looked at, and the position after it
            this.anchorPosition = 0;
            this.pagesFollowed = 0;
            this.terms = query ? String(query).toLowerCase().split(/\s+/).filter(function (t) { return t.length > 0; }) : null;
            this.fill(feed);
        }

        matches(it, chunkLower) {
            for (let i = 0; i < this.terms.length; i++) if (chunkLower.indexOf(this.terms[i]) < 0) return false;
            const text = (it.title + " " + stripToText(it.description)).toLowerCase();
            for (let i = 0; i < this.terms.length; i++) if (text.indexOf(this.terms[i]) < 0) return false;
            return true;
        }

        fill(feed) {
            const results = [];
            for (;;) {
                while (results.length < PAGE_SIZE && this.position < feed.count) {
                    const index = feed.indexAt(this.position++);
                    let chunkLower = null;
                    if (this.terms) {
                        chunkLower = feed.xml.substring(feed.starts[index], feed.ends[index]).toLowerCase();
                        let possible = true;
                        for (let i = 0; i < this.terms.length && possible; i++) possible = chunkLower.indexOf(this.terms[i]) >= 0;
                        if (!possible) continue;
                    }
                    const it = feed.item(index, true);
                    if (!it) continue;
                    this.anchorGuid = own(it.guid);
                    this.anchorPosition = this.position;
                    if (this.terms && !this.matches(it, chunkLower)) continue;
                    results.push(episodeDetails(this.show, it));
                }
                if (results.length >= PAGE_SIZE || !feed.next || this.pagesFollowed >= MAX_PAGER_PAGES) break;
                // This page of a paged feed is used up: move on to the next one.
                let nextFeed;
                try { nextFeed = loadFeed(feed.next, true); }
                catch (e) { note("Stopped paging " + hostOf(feed.next) + ": " + (e && e.message ? e.message : e)); feed = { count: 0, next: "" }; break; }
                this.pagesFollowed++;
                this.pageUrl = nextFeed.url;
                this.position = 0;
                this.anchorGuid = null;
                this.anchorPosition = 0;
                feed = nextFeed;
            }
            this.results = results;
            this.hasMore = this.position < feed.count || (!!feed.next && this.pagesFollowed < MAX_PAGER_PAGES);
        }

        nextPage() {
            const feed = loadFeed(this.pageUrl, true);
            // The feed may have gained episodes since the last page was built. If the episode we
            // last looked at has moved, shift our place by the same amount so nothing repeats.
            if (this.anchorGuid && this.anchorPosition > 0) {
                const at = this.anchorPosition <= feed.count ? feed.item(feed.indexAt(this.anchorPosition - 1), false) : null;
                if (!at || at.guid !== this.anchorGuid) {
                    for (let p = 0; p < feed.count; p++) {
                        const it = feed.item(feed.indexAt(p), false);
                        if (it && it.guid === this.anchorGuid) {
                            this.position = Math.max(0, this.position + (p + 1 - this.anchorPosition));
                            this.anchorPosition = p + 1;
                            break;
                        }
                    }
                }
            }
            this.fill(feed);
            return this;
        }
    }

    /** Finds one episode, following "next" pages of a paged feed if needed. */
    function locateEpisode(ref) {
        const first = loadFeed(ref.feed);
        const show = showOf(first, ref.title);
        const seen = {};
        let feed = first;
        for (let hop = 0; hop < MAX_FEED_PAGES && feed; hop++) {
            if (seen[feed.url]) break;
            seen[feed.url] = true;
            const it = feed.findByGuid(ref.guid);
            if (it) return { show: show, item: it };
            if (!feed.next) break;
            try { feed = loadFeed(feed.next, true); } catch (e) { break; }
        }
        return null;
    }

    // ------------------------------------------------------------------------------------
    // Chapters
    // ------------------------------------------------------------------------------------
    function buildChapters(marks, duration) {
        const clean = [];
        for (let i = 0; i < marks.length; i++) {
            const start = Number(marks[i].start);
            if (isFinite(start) && start >= 0) clean.push({ start: start, title: String(marks[i].title || "").trim() });
        }
        clean.sort(function (a, b) { return a.start - b.start; });
        const out = [];
        for (let i = 0; i < clean.length; i++) {
            const end = i + 1 < clean.length ? clean[i + 1].start : (duration > clean[i].start ? duration : clean[i].start + 86400);
            if (end <= clean[i].start) continue;
            out.push({ name: own(clean[i].title || ("Chapter " + (out.length + 1))), type: Type.Chapter.NORMAL, timeStart: clean[i].start, timeEnd: end });
        }
        return out;
    }

    function chaptersOf(it) {
        if (it.psc) return buildChapters(it.psc, it.duration);
        if (!it.chaptersUrl) return [];
        const data = getJson(it.chaptersUrl);
        const list = data && Array.isArray(data.chapters) ? data.chapters : [];
        const marks = [];
        for (let i = 0; i < list.length; i++) {
            const c = list[i];
            if (!c || c.toc === false) continue;                       // "toc": false marks are not meant to be listed
            marks.push({ start: typeof c.startTime === "string" ? parseNpt(c.startTime) : c.startTime, title: c.title });
        }
        return buildChapters(marks, it.duration);
    }

    // ------------------------------------------------------------------------------------
    // Directories (Apple Podcasts / iTunes Search, fyyd, gpodder.net)
    // ------------------------------------------------------------------------------------
    function country() {
        const i = typeof settings.countryIndex === "number" ? settings.countryIndex : parseInt(settings.countryIndex, 10);
        return countries[i] || countries[0] || "us";
    }

    function isExplicit(x) {
        const v = String(x.contentAdvisoryRating || x.trackExplicitness || x.collectionExplicitness || "").toLowerCase();
        return v === "explicit";
    }

    function artworkOf(x) {
        return x.artworkUrl600 || x.artworkUrl160 || x.artworkUrl100 || x.artworkUrl60 || "";
    }

    /** One iTunes "podcastEpisode" result -> a playable episode, or null if it lacks a feed or audio. */
    function itunesEpisode(ep, showsById) {
        if (!ep || ep.wrapperType !== "podcastEpisode") return null;
        const parent = showsById[ep.collectionId] || {};
        const feedUrl = normalizeFeedUrl(ep.feedUrl || parent.feedUrl || "", 0);
        const mediaUrl = String(ep.episodeUrl || "");
        if (!feedUrl || !/^https?:\/\//i.test(mediaUrl)) return null;
        if (settings.hideExplicit && (isExplicit(ep) || isExplicit(parent))) return null;

        const type = ep.episodeContentType === "video" ? "video/" + (ep.episodeFileExtension || "mp4") : "";
        const media = classifyMedia(ep.episodeFileExtension ? "x." + ep.episodeFileExtension : mediaUrl, type, true)
            || { kind: "audio", container: "audio/mp3", label: "MP3" };
        const duration = ep.trackTimeMillis > 0 ? Math.round(ep.trackTimeMillis / 1000) : 0;
        const art = artworkOf(ep) || artworkOf(parent);
        const show = { url: feedUrl, title: ep.collectionName || parent.collectionName || hostOf(feedUrl), image: artworkOf(parent) || art };
        const guid = String(ep.episodeGuid || mediaUrl);
        const details = {
            id: new PlatformID(PLATFORM, feedUrl + "#" + guid, config.id),
            name: String(ep.trackName || "Untitled episode"),
            thumbnails: new Thumbnails(art ? [new Thumbnail(art, 0)] : []),
            author: authorLink(show),
            datetime: parseDate(ep.releaseDate),
            duration: duration,
            viewCount: -1,
            url: episodeUrl(feedUrl, guid, false),
            isLive: false,
            description: richText(String(ep.description || ep.shortDescription || ""), MAX_DESCRIPTION),
            video: mediaDescriptor(media, mediaUrl, duration, 0),
            subtitles: []
        };
        if (ep.trackViewUrl) details.shareUrl = String(ep.trackViewUrl);
        return new PlatformVideoDetails(details);
    }

    function itunesEpisodes(results) {
        const shows = {};
        const list = Array.isArray(results) ? results : [];
        for (let i = 0; i < list.length; i++) {
            const r = list[i];
            if (r && r.kind === "podcast" && r.collectionId) shows[r.collectionId] = r;
        }
        const out = [];
        for (let i = 0; i < list.length; i++) {
            const e = itunesEpisode(list[i], shows);
            if (e) out.push(e);
        }
        return out;
    }

    function podcastLink(feedUrl, name, image, subscribers) {
        const feed = normalizeFeedUrl(feedUrl, 0);
        if (!feed || !name) return null;
        const link = new PlatformAuthorLink(new PlatformID(PLATFORM, feed, config.id), String(name), channelUrl(feed), String(image || ""));
        if (subscribers > 0) link.subscribers = Math.round(subscribers);
        return link;
    }

    function parseItunesShows(data) {
        const out = [];
        const list = data && Array.isArray(data.results) ? data.results : [];
        for (let i = 0; i < list.length; i++) {
            const r = list[i];
            if (!r || !r.feedUrl) continue;                            // Apple-only shows have no public feed
            if (settings.hideExplicit && isExplicit(r)) continue;
            const link = podcastLink(r.feedUrl, r.collectionName || r.trackName, artworkOf(r));
            if (link) out.push(link);
        }
        return out;
    }

    function parseFyydShows(data) {
        const out = [];
        const list = data && Array.isArray(data.data) ? data.data : [];
        for (let i = 0; i < list.length; i++) {
            const r = list[i];
            if (!r) continue;
            const link = podcastLink(r.xmlURL, r.title, r.layoutImageURL || r.imgURL || r.thumbImageURL || r.smallImageURL);
            if (link) out.push(link);
        }
        return out;
    }

    function parseGpodderShows(data) {
        const out = [];
        const list = Array.isArray(data) ? data : [];
        for (let i = 0; i < list.length; i++) {
            const r = list[i];
            if (!r) continue;
            const link = podcastLink(r.url, r.title, r.scaled_logo_url || r.logo_url, r.subscribers);
            if (link) out.push(link);
        }
        return out;
    }

    function directoryUrls(query) {
        const q = enc(query);
        return {
            apple: ITUNES + "/search?media=podcast&entity=podcast&limit=30&country=" + country().toUpperCase() + "&term=" + q,
            fyyd: FYYD + "/search/podcast?count=30&title=" + q,
            gpodder: GPODDER + "/search.json?q=" + q
        };
    }

    function searchDirectories(query) {
        const urls = directoryUrls(query);
        const which = typeof settings.directoryIndex === "number" ? settings.directoryIndex : (parseInt(settings.directoryIndex, 10) || 0);
        if (which === DIRECTORY_FYYD) return parseFyydShows(getJson(urls.fyyd));
        if (which === DIRECTORY_GPODDER) return parseGpodderShows(getJson(urls.gpodder));
        if (which !== DIRECTORY_ALL) return parseItunesShows(getJson(urls.apple));

        // All three at once; any one of them failing just contributes nothing.
        const parsers = [parseItunesShows, parseFyydShows, parseGpodderShows];
        const order = [urls.apple, urls.fyyd, urls.gpodder];
        let lists;
        try {
            const headers = { Accept: "application/json" };
            const responses = http.batch().GET(order[0], headers, false).GET(order[1], headers, false).GET(order[2], headers, false).execute();
            lists = parsers.map(function (parse, i) {
                const r = responses[i];
                if (!r || !r.isOk || !r.body) return [];
                try { return parse(JSON.parse(r.body)); } catch (e) { return []; }
            });
        } catch (e) {
            lists = parsers.map(function (parse, i) { return parse(getJson(order[i])); });
        }
        // Interleave so one directory doesn't bury the others, dropping repeats of the same feed.
        const seen = {}, out = [];
        const longest = Math.max(lists[0].length, lists[1].length, lists[2].length);
        for (let i = 0; i < longest; i++) {
            for (let l = 0; l < lists.length; l++) {
                const link = lists[l][i];
                if (!link) continue;
                const key = String(link.id.value).replace(/^https?:\/\//, "").replace(/\/+$/, "").toLowerCase();
                if (seen[key]) continue;
                seen[key] = true;
                out.push(link);
            }
        }
        return out;
    }

    function homeEpisodes() {
        const cc = country();
        const now = Date.now();
        if (homeCache && homeCache.country === cc && now - homeCache.time < HOME_TTL_MS) return itunesEpisodes(homeCache.results);

        let chart = getJson(CHARTS + "/" + cc + "/podcasts/top/" + HOME_SHOWS + "/podcasts.json");
        if ((!chart || !chart.feed || !Array.isArray(chart.feed.results) || !chart.feed.results.length) && cc !== "us")
            chart = getJson(CHARTS + "/us/podcasts/top/" + HOME_SHOWS + "/podcasts.json");
        const rows = chart && chart.feed && Array.isArray(chart.feed.results) ? chart.feed.results : [];
        const ids = [];
        for (let i = 0; i < rows.length; i++) {
            const id = rows[i] ? String(rows[i].id || "") : "";
            if (/^\d+$/.test(id)) ids.push(id);
        }
        if (!ids.length) return [];

        // One request: each show comes back followed by its newest episode.
        const data = getJson(ITUNES + "/lookup?id=" + ids.join(",") + "&media=podcast&entity=podcastEpisode&limit=1&country=" + cc.toUpperCase());
        const results = data && Array.isArray(data.results) ? data.results : [];
        const episodes = itunesEpisodes(results);
        if (episodes.length) homeCache = { time: now, country: cc, results: results };
        return episodes;
    }

    // ------------------------------------------------------------------------------------
    // Plugin entry points
    // ------------------------------------------------------------------------------------
    source.enable = function (conf, sett, savedState) {
        config = conf || {};
        settings = sett || {};
        const list = (config.settings || []).filter(function (s) { return s && s.variable === "countryIndex"; })[0];
        const codes = list && Array.isArray(list.options)
            ? list.options.map(function (o) { return String(o).split(" - ")[0].trim().toLowerCase(); }).filter(function (c) { return /^[a-z]{2}$/.test(c); })
            : [];
        countries = codes.length ? codes : ["us"];
        homeCache = null;
    };

    source.disable = function () {
        feedCache.clear();
        feedAliases.clear();
        homeCache = null;
    };

    source.getHome = function () {
        try {
            if (settings.showHome === false) return new ContentPager([], false, {});
            return new ContentPager(homeEpisodes(), false, {});
        } catch (e) {
            note("Home failed: " + (e && e.message ? e.message : e));
            return new ContentPager([], false, {});
        }
    };

    source.searchSuggestions = function (query) {
        return [];
    };

    source.getSearchCapabilities = function () {
        return { types: [Type.Feed.Mixed], sorts: [Type.Order.Chronological], filters: [] };
    };

    /** "Media" search: episodes. A pasted feed address lists that feed's episodes instead. */
    source.search = function (query, type, order, filters) {
        try {
            const feedUrl = feedUrlFromQuery(query);
            if (feedUrl) return new FeedPager(loadFeed(feedUrl), null);
            const q = String(query || "").trim();
            if (!q) return new ContentPager([], false, {});
            const data = getJson(ITUNES + "/search?media=podcast&entity=podcastEpisode&limit=" + SEARCH_LIMIT +
                "&country=" + country().toUpperCase() + (settings.hideExplicit ? "&explicit=No" : "") + "&term=" + enc(q));
            const episodes = itunesEpisodes(data ? data.results : []);
            if (order === Type.Order.Chronological) episodes.sort(function (a, b) { return b.datetime - a.datetime; });
            return new ContentPager(episodes, false, {});
        } catch (e) {
            note("Search failed: " + (e && e.message ? e.message : e));
            return new ContentPager([], false, {});
        }
    };

    /** "Creators" search: podcasts. A pasted feed address returns that podcast. */
    source.searchChannels = function (query) {
        try {
            const feedUrl = feedUrlFromQuery(query);
            if (feedUrl) {
                const feed = loadFeed(feedUrl);
                const show = showOf(feed);
                return new ChannelPager([authorLink(show)], false, {});
            }
            const q = String(query || "").trim();
            if (!q) return new ChannelPager([], false, {});
            return new ChannelPager(searchDirectories(q), false, {});
        } catch (e) {
            note("Podcast search failed: " + (e && e.message ? e.message : e));
            return new ChannelPager([], false, {});
        }
    };

    source.isChannelUrl = function (url) {
        const ref = parseRef(url);
        return !!ref && ref.guid === null;
    };

    source.getChannel = function (url) {
        const ref = parseRef(url);
        if (!ref || ref.guid !== null) throw new ScriptException("Not a podcast feed address: " + url);
        return channelOf(loadFeed(ref.feed), url, ref.title);
    };

    source.getChannelCapabilities = function () {
        // "Subscriptions" (rather than "Mixed") keeps feed addresses out of Grayjay's Subscription
        // Exchange, which would otherwise upload them. A private feed's address is its password.
        return { types: [Type.Feed.Subscriptions], sorts: [Type.Order.Chronological], filters: [] };
    };

    source.getChannelContents = function (url, type, order, filters) {
        const ref = parseRef(url);
        if (!ref) throw new ScriptException("Not a podcast feed address: " + url);
        return new FeedPager(loadFeed(ref.feed), null);
    };

    source.getSearchChannelContentsCapabilities = function () {
        return { types: [Type.Feed.Mixed], sorts: [Type.Order.Chronological], filters: [] };
    };

    source.searchChannelContents = function (url, query, type, order, filters) {
        const ref = parseRef(url);
        if (!ref) throw new ScriptException("Not a podcast feed address: " + url);
        return new FeedPager(loadFeed(ref.feed), query);
    };

    source.isContentDetailsUrl = function (url) {
        const ref = parseRef(url);
        return !!ref && ref.guid !== null;
    };

    source.getContentDetails = function (url) {
        const ref = parseRef(url);
        if (!ref || ref.guid === null) throw new ScriptException("Not a podcast episode address: " + url);
        const found = locateEpisode(ref);
        if (!found) throw new UnavailableException("This episode is no longer in the podcast's feed.");
        return episodeDetails(found.show, found.item);
    };

    source.getContentChapters = function (url) {
        try {
            const ref = parseRef(url);
            if (!ref || ref.guid === null || !ref.chapters) return [];
            const found = locateEpisode(ref);
            return found ? chaptersOf(found.item) : [];
        } catch (e) {
            note("Chapters failed: " + (e && e.message ? e.message : e));
            return [];
        }
    };
})();
