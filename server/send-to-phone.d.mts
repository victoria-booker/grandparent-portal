export interface WhatsAppConfig {
  token?: string;
  phoneId?: string;
  version: string;
  photoTemplate: string;
  alertTemplate?: string;
  alertProfile?: string;
  recipients: { v?: string; c?: string };
}

export function whatsappConfig(env: Record<string, string | undefined>): WhatsAppConfig;
