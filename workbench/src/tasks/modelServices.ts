export const modelServices = { deepseek: 'DeepSeek', kimi: 'Kimi 国际站', 'kimi-cn': 'Kimi 中国站' } as const;
export type ModelServiceId = keyof typeof modelServices;
export interface ModelConnection { id: ModelServiceId; model: string; configured: boolean }
