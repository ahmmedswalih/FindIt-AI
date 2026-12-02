import axios from 'axios';

const api = axios.create({ baseURL: import.meta.env.VITE_API_URL || 'http://localhost:5000/api', timeout: 20000 });
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('findit_token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});
api.interceptors.response.use((response) => response, (error) => {
  if (error.response?.status === 401) {
    localStorage.removeItem('findit_token');
    localStorage.removeItem('findit_user');
  }
  return Promise.reject(error);
});
export const apiMessage = (error, fallback = 'Something went wrong. Please try again.') => error.response?.data?.message || error.message || fallback;
export default api;
