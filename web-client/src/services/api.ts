import axios from 'axios';

// Same-origin by default. Separate frontend deployments can supply an API origin at build time.
const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api',
  headers: {
    'Content-Type': 'application/json',
  },
});

// Intercept requests to add auth token
api.interceptors.request.use((config) => {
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
    if (error.response?.status === 401 && error.config?.headers?.Authorization === `Bearer ${localStorage.getItem('numo_token')}`) {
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
  filters: { terms: string[]; sender: string | null; start: string | null; end: string | null };
  sources: InboxSource[];
  answer: {
    status: 'answered' | 'insufficient' | 'unavailable';
    text?: string;
    calculation?: { label: string; equation: string; inputs: { sourceId: string | null; quote: string }[] };
    claims: { text: string; quote: string; sourceId: string }[];
  } | null;
}
export interface YanaTurn { question: string; reply: string; sourceIds: string[] }
export const queryInbox = (query: string, mode: 'ask' | 'search', signal: AbortSignal, history: YanaTurn[] = []) =>
  api.post<InboxResult>('/inbox/query', { query, mode, history, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }, { signal });

export interface Attachment {
  id: string;
  filename: string;
  size_bytes: number;
  available: boolean;
}
export type OutboundFile = { filename: string; contentType: string; content: string } | { id: string };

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
  sendEmail: (data: { clientMessageId?: string; to: string[]; cc?: string[]; bcc?: string[]; subject: string; body: string; replyToEmailId?: string; attachments?: OutboundFile[] }) =>
    api.post('/emails/send', data),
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
