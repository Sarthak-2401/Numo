import axios from 'axios';
import { isDemo } from '../demo/mode';

// Same-origin by default. Separate frontend deployments can supply an API origin at build time.
const api = axios.create({
  baseURL: isDemo ? undefined : import.meta.env.VITE_API_URL || '/api',
  headers: {
    'Content-Type': 'application/json',
  },
});

// A demo tab has no network transport, even for unsupported API operations.
if (isDemo) {
  api.defaults.adapter = async config => (await import('../demo/adapter')).demoAdapter(config);
}

// Intercept requests to add auth token
api.interceptors.request.use((config) => {
  if (isDemo) return config;
  const token = localStorage.getItem('numo_token');
  if (token && !config.headers.Authorization) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Intercept responses for auth errors
api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (!isDemo && error.response?.status === 401 && error.config?.headers?.Authorization === `Bearer ${localStorage.getItem('numo_token')}`) {
      localStorage.removeItem('numo_token');
      localStorage.removeItem('numo_user');
      window.location.href = '/login';
    }
    return Promise.reject(error);
  }
);

// Auth
export const authAPI = {
  register: (phone: string, password: string) =>
    api.post('/auth/register', { phone, password, method: 'web' }),
  login: (phone: string, password: string) =>
    api.post('/auth/login', { phone, password }),
  sendOTP: (phone: string) =>
    api.post('/auth/send-otp', { phone, method: 'web' }),
  verifyOTP: (phone: string, code: string, registrationId?: string) =>
    api.post('/auth/verify-otp', { phone, code, registrationId }),
  sendEmailCode: (enrollmentToken: string, email: string) =>
    api.post('/auth/enrollment/email', { enrollmentToken, email }),
  confirmEmail: (enrollmentToken: string, code: string) =>
    api.post('/auth/enrollment/confirm', { enrollmentToken, code }),
  requestRecovery: (phone: string) => api.post('/auth/recovery/request', { phone }),
  confirmRecovery: (token: string) => api.post('/auth/recovery/confirm', { token }),
  getMe: () => api.get('/auth/me'),
};

// Emails
export interface InboxSource {
  id: string;
  conversationId: string | null;
  sender: string;
  senderEmail: string;
  subject: string;
  excerpt: string;
  date: string;
}
export interface InboxResult {
  compose?: ComposeRequest;
  filters: { terms: string[]; sender: string | null; start: string | null; end: string | null };
  sources: InboxSource[];
  answer: {
    status: 'answered' | 'insufficient' | 'unavailable';
    text?: string;
    sourceLimit?: number;
    calculation?: { label: string; equation: string; inputs: { sourceId: string | null; quote: string }[] };
    claims: { text: string; quote: string; sourceId: string }[];
  } | null;
}
export interface YanaTurn { question: string; reply: string; sourceIds: string[] }
export function newMessageId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
export interface MailboxFile { id: string; emailId: string; filename: string; size_bytes: number; subject: string; date: string }
export type ComposeRequest = { kind:'schedule'; localTime:string } | {
  kind:'new'; target:string; recipients:string[]; subject:string; body:string; replyToEmailId?:string; needsFile:boolean; extendDraft?:boolean; localTime?:string; files:MailboxFile[];
};
export const queryInbox = (query: string, mode: 'ask' | 'search', signal: AbortSignal, history: YanaTurn[] = [],
  contacts?: { active?: string; messageId?: string; names: { name: string; email: string }[] }) =>
  api.post<InboxResult>('/inbox/query', { query, mode, history, contacts, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }, { signal });

export interface Attachment {
  id: string;
  filename: string;
  size_bytes: number;
  available: boolean;
}
export type OutboundFile = { filename: string; contentType: string; content: string } | { id: string };
export interface OutgoingMail { clientMessageId?: string; to: string[]; cc?: string[]; bcc?: string[]; subject: string; body: string; replyToEmailId?: string; attachments?: OutboundFile[] }

export function encodeFile(file: File): Promise<OutboundFile> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ filename: file.name, contentType: file.type,
      content: String(reader.result).split(',')[1] || '' });
    reader.onerror = () => reject(new Error('Could not read ' + file.name));
    reader.readAsDataURL(file);
  });
}

export const emailAPI = {
  getEmails: (folder = 'inbox', filter = 'all', page = 1) =>
    api.get(`/emails?folder=${folder}&filter=${filter}&page=${page}`),
  getConversations: () =>
    api.get('/emails/conversations'),
  getConversation: (id: string) =>
    api.get(`/emails/conversation/${id}`),
  getEmail: (id: string) =>
    api.get(`/emails/${id}`),
  downloadFile: (emailId: string, fileId: string) =>
    api.get<Blob>(`/emails/${emailId}/attachments/${fileId}`, { responseType: 'blob' }),
  sendEmail: (data: OutgoingMail) =>
    api.post('/emails/send', data),
  scheduleEmail: (data: OutgoingMail, sendAt: string) =>
    api.post<{status:string; sendAt:string}>('/emails/schedule', { ...data, sendAt }),
  markUrgent: (id: string, urgent: boolean) => api.put('/emails/' + id + '/urgent', { urgent }),
  updateEmail: (id: string, data: { isRead?: boolean; isFavorite?: boolean; isSpam?: boolean; isTrash?: boolean }) =>
    api.patch(`/emails/${id}`, data),
  markAsRead: (id: string) =>
    api.put(`/emails/${id}/read`),
  deleteEmail: (id: string) =>
    api.delete(`/emails/${id}`),
};

// Settings
export const settingsAPI = {
  getSettings: () => api.get('/settings'),
  updateSettings: (data: { displayName?: string; language?: string; profilePicture?: string }) =>
    api.put('/settings', data),
  changePassword: (currentPassword: string, newPassword: string) =>
    api.put('/settings/password', { currentPassword, newPassword }),
  createAlias: (aliasName: string, displayName?: string) =>
    api.post('/settings/aliases', { aliasName, displayName }),
  deleteAlias: (id: string) =>
    api.delete(`/settings/aliases/${id}`),
};

export default api;
