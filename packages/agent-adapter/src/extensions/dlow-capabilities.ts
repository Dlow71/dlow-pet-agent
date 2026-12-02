import { toolExtension, type DlowToolState } from './dlow-tools';
export const createDlowCapabilitiesExtension = (state: DlowToolState) =>
  toolExtension('dlow-capabilities', state, name => !['create_reminder', 'list_reminders', 'delegate_tasks'].includes(name));
