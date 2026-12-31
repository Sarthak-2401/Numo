import type { AxiosAdapter } from 'axios';
import { handleDemoRequest } from './mailbox';
import { demoQuery } from './yana';

export const demoAdapter: AxiosAdapter = async config => {
  const { url, method } = config;
  const body = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
  const data = url === '/inbox/query' && method === 'post'
    ? demoQuery(body)
    : handleDemoRequest(method!.toUpperCase(), url!, body);
  return { data, status: 200, statusText: 'OK', headers: {}, config };
};
