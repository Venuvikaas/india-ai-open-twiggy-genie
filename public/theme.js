(() => {
  const themeKey = 'twiggy_theme';
  const systemTheme = matchMedia('(prefers-color-scheme: dark)');
  const root = document.documentElement;
  const browserColor = document.querySelector('meta[name="theme-color"]');
  let preference;
  let control;

  function readPreference() {
    try {
      const value = localStorage.getItem(themeKey);
      return value === 'light' || value === 'dark' ? value : undefined;
    } catch {
      return undefined;
    }
  }

  function applyTheme() {
    const theme = preference ?? (systemTheme.matches ? 'dark' : 'light');
    root.dataset.theme = theme;
    browserColor.content = theme === 'dark' ? '#111914' : '#f9f7ef';
    if (!control) return;

    const nextTheme = theme === 'dark' ? 'light' : 'dark';
    const label = nextTheme === 'dark' ? 'Dark mode' : 'Light mode';
    control.setAttribute('aria-label', 'Switch to ' + label.toLowerCase());
    control.title = control.getAttribute('aria-label');
    control.querySelector('.theme-label').textContent = label;
    control.querySelector('.theme-icon').textContent = nextTheme === 'dark' ? '☾' : '☀';
  }

  preference = readPreference();
  applyTheme();

  document.addEventListener('DOMContentLoaded', () => {
    control = document.getElementById('theme-toggle');
    applyTheme();
    control.hidden = false;
    control.addEventListener('click', () => {
      preference = root.dataset.theme === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(themeKey, preference); } catch { /* This tab can still toggle. */ }
      applyTheme();
    });
  }, { once: true });

  systemTheme.addEventListener('change', () => {
    if (!preference) applyTheme();
  });
  window.addEventListener('storage', event => {
    if (event.key !== themeKey && event.key !== null) return;
    preference = readPreference();
    applyTheme();
  });
})();
