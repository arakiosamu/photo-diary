// scripts/put-comment.mjs の型（テストから読むため）
export interface Relay { url: string; token: string }
export interface CommentPhoto { slot: number; width: number; height: number }
export interface Comment { text: string; updatedAt: string; photos?: CommentPhoto[] }
export type Comments = Record<string, Comment>;
export interface Image { bytes: Uint8Array; width: number; height: number }
export const COMMENTS_DATE: string;
export const MAX_COMMENT_CHARS: number;
export const MAX_COMMENT_PHOTOS: number;
export const COMMENT_PHOTO_EDGE: number;
export const COMMENT_PHOTO_KIND: string;
export function commentPhotoDate(date: string, slot: number): string;
export function parseCommentPhotos(raw: unknown): CommentPhoto[];
export function isYmd(s: string | null | undefined): boolean;
export function normalizeComment(raw: string): string;
export function parseArgs(argv: string[]): { date: string | null; text: string | null; textFile: string | null; delete: boolean; show: boolean; images: string[]; removeImages: boolean; help?: boolean };
export function getComments(relay: Relay, fetchImpl?: typeof fetch): Promise<Comments>;
export function updateComment(relay: Relay, date: string, change?: { text?: string | null; images?: Image[]; removeImages?: boolean }, opts?: { fetchImpl?: typeof fetch; now?: Date }): Promise<Comment | null>;
export function putComment(relay: Relay, date: string, text: string, opts?: { fetchImpl?: typeof fetch; now?: Date }): Promise<string | null>;
export function jpegOrientation(bytes: Uint8Array): number;
export function fitSize(w: number, h: number, maxEdge?: number): { width: number; height: number };
export function orient(src: Uint8Array, w: number, h: number, o: number): { data: Uint8Array; width: number; height: number };
export function processImage(bytes: Uint8Array, opts?: { maxEdge?: number; quality?: number }): Promise<Image>;
export function relayFromEnv(env?: Record<string, string | undefined>): Relay;
export function isMain(argv1?: string, selfUrl?: string): boolean;
export function main(argv?: string[], opts?: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch; readText?: (p: string) => string; readBytes?: (p: string) => Uint8Array; log?: (s: string) => void }): Promise<number>;
