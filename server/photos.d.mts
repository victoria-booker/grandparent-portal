import type { Connect } from 'vite';
export function photoApi(path: string, options?: { https?: boolean; cookiePath?: string; geocoderUrl?: string; tileUrl?: string; tileAttribution?: string }): Connect.NextHandleFunction;
