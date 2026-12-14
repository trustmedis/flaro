import { toastManager } from '@/siteplane/components/toast';

export const notify = {
  error: (message: string) => toastManager.add({ title: message, type: 'error' }),
  info: (message: string) => toastManager.add({ title: message }),
  success: (message: string) => toastManager.add({ title: message, type: 'success' }),
};
