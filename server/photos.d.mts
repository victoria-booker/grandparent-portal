import type { Connect } from 'vite';
import type { WhatsAppConfig } from './send-to-phone.mjs';
export function photoApi(path: string, options?: { https?: boolean; whatsapp?: WhatsAppConfig; cookiePath?: string; geocoderUrl?: string; tileUrl?: string; tileAttribution?: string }): Connect.NextHandleFunction;
