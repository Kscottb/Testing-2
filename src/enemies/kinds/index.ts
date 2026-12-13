/**
 * The registration list of enemy kinds: the ONLY place a kind is registered. One import line and one
 * array entry per kind; the manager registers the gray-box placeholder for every type missing here.
 */
import type { EnemyKind } from '../../core/types';
import { bulwarkKind } from './bulwark';
import { lancerKind } from './lancer';
import { riveterKind } from './riveter';
import { skitterKind } from './skitter';
import { tickKind } from './tick';
import { waspKind } from './wasp';

export const ENEMY_KINDS: readonly EnemyKind[] = [skitterKind, tickKind, riveterKind, waspKind, lancerKind, bulwarkKind];
