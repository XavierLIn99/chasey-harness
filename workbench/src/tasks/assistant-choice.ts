export type BuiltinAssistantId = 'codex' | 'claude' | 'harness';
export type AssistantChoiceId = BuiltinAssistantId | 'none' | 'custom';
export type AssistantChoice = { id: AssistantChoiceId; name?: string };
export type AssistantPreference = { selection: AssistantChoice | null };
