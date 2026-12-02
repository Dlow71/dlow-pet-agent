import { toolExtension, type DlowToolState } from './dlow-tools';
export const createDlowSubagentsExtension = (state: DlowToolState) =>
  toolExtension('dlow-subagents', state, name => name === 'delegate_tasks');
