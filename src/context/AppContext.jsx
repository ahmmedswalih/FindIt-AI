import { createContext, useContext, useEffect, useState } from 'react';
import api from '../services/api';

const AppContext = createContext();
const THEME_KEY = 'findit_theme';

export function AppProvider({ children }) {
  const [user, setUser] = useState(() => JSON.parse(localStorage.getItem('findit_user') || 'null'));
  const [theme, setTheme] = useState(() => localStorage.getItem(THEME_KEY) || 'dark');
  const [authLoading, setAuthLoading] = useState(Boolean(localStorage.getItem('findit_token')));

  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem(THEME_KEY, theme); }, [theme]);
  useEffect(() => { if (user) localStorage.setItem('findit_user', JSON.stringify(user)); else localStorage.removeItem('findit_user'); }, [user]);
  const logout = () => { localStorage.removeItem('findit_token'); setUser(null); };
  useEffect(() => {
    if (!localStorage.getItem('findit_token')) { setAuthLoading(false); return; }
    api.get('/auth/me').then(({ data }) => setUser(data)).catch(logout).finally(() => setAuthLoading(false));
  }, []);

  const save = ({ token, user: account }) => { localStorage.setItem('findit_token', token); setUser(account); };
  const login = async (email, password) => { const { data } = await api.post('/auth/login', { email, password }); save(data); return data.user; };
  const register = async (account) => { const { data } = await api.post('/auth/register', account); save(data); return data.user; };
  const toggleTheme = () => setTheme(current => current === 'light' ? 'dark' : 'light');
  const updateUser = (updates) => setUser(current => ({ ...current, ...updates, initial: updates.name ? updates.name[0].toUpperCase() : current.initial }));

  return <AppContext.Provider value={{ user, authLoading, login, register, saveAuth: save, logout, theme, toggleTheme, updateUser }}>{children}</AppContext.Provider>;
}
export const useApp = () => useContext(AppContext);
