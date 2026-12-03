import { ui } from './interface-language';
export const modelServices = { deepseek: 'DeepSeek', kimi: ui("Kimi 国际站"), 'kimi-cn': ui("Kimi 中国站") } as const;
export type ModelServiceId = keyof typeof modelServices;
export interface ModelConnection { id: ModelServiceId; model: string; configured: boolean }
