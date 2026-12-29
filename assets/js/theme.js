/* light / dark switch, remembered per browser */
(function () {
  const root = document.documentElement, KEY = 'bb-theme';
  let saved; try { saved = localStorage.getItem(KEY); } catch (e) {}
  const sys = matchMedia('(prefers-color-scheme:dark)');
  let btn;
  const apply = t => {
    root.dataset.theme = t;
    const m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = t === 'dark' ? '#111418' : '#f6f7f9';
    if (btn) { btn.textContent = t === 'dark' ? '\u2600\uFE0F' : '\uD83C\uDF19'; btn.title = btn.ariaLabel = t === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'; }
  };
  apply(saved || (sys.matches ? 'dark' : 'light'));
  sys.addEventListener('change', e => { if (!saved) apply(e.matches ? 'dark' : 'light'); });
  window.toggleTheme = () => { saved = root.dataset.theme === 'dark' ? 'light' : 'dark'; try { localStorage.setItem(KEY, saved); } catch (e) {} apply(saved); };
  addEventListener('DOMContentLoaded', () => {
    if (!document.querySelector('.a2')) return; // only the sign-in page has no menu
    btn = document.createElement('button'); btn.type = 'button'; btn.id = 'themeBtn';
    btn.onclick = window.toggleTheme;
    document.documentElement.appendChild(btn); // outside body, so page re-renders keep it
    apply(root.dataset.theme);
  });
})();
