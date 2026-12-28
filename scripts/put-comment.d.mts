// scripts/put-comment.mjs の型（テストから読むため）
export interface Relay { url: string; token: string }
export type Comments = Record<string, { text: string; updatedAt: string }>;
export const COMMENTS_DATE: string;
export const MAX_COMMENT_CHARS: number;
export function isYmd(s: string | null | undefined): boolean;
export function normalizeComment(raw: string): string;
export function parseArgs(argv: string[]): { date: string | null; text: string | null; textFile: string | null; delete: boolean; show: boolean; help?: boolean };
export function getComments(relay: Relay, fetchImpl?: typeof fetch): Promise<Comments>;
export function putComment(relay: Relay, date: string, text: string, opts?: { fetchImpl?: typeof fetch; now?: Date }): Promise<string | null>;
export function relayFromEnv(env?: Record<string, string | undefined>): Relay;
export function main(argv?: string[], opts?: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch; readText?: (p: string) => string; log?: (s: string) => void }): Promise<number>;
