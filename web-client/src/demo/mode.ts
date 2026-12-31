// Decide once at page load. Entering or leaving the real app is a full navigation.
export const standalone = import.meta.env.MODE === 'portfolio';
export const isDemo = standalone || /^\/demo(?:\/|$)/.test(window.location.pathname);
export const inboxPath = isDemo ? '/inbox' : '/';
export const logo = import.meta.env.BASE_URL + 'favicon.svg';
