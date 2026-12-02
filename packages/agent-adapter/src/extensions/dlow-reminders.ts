import { toolExtension, type DlowToolState } from './dlow-tools';
export const createDlowRemindersExtension = (state: DlowToolState) =>
  toolExtension('dlow-reminders', state, name => ['create_reminder', 'list_reminders'].includes(name));
