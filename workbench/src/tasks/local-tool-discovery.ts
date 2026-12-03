import { z } from 'zod';
import { localToolPathSchema, type LocalTool } from './local-tools.js';

export const localToolDiscoveryInputSchema = z.object({
  pythonPath: localToolPathSchema.optional(),
  appPaths: z.object({ ovito: localToolPathSchema.optional(), vesta: localToolPathSchema.optional() }).strict().optional(),
}).strict();
export type LocalToolDiscoveryInput = z.infer<typeof localToolDiscoveryInputSchema>;
export type LocalToolDiscoveryItem = {
  key: 'ovito' | 'vesta' | 'ase' | 'pymatgen';
  name: string;
  kind: LocalTool['kind'];
  status: 'found' | 'missing' | 'unchecked';
  path?: string;
  message: string;
  module?: string;
};
export type LocalToolDiscovery = {
  checkedAt: string;
  items: LocalToolDiscoveryItem[];
  pythonOptions?: { label: string; path: string }[];
};
