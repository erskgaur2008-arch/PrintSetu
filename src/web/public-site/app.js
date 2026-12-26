(() => {
  const tabs = Array.from(document.querySelectorAll('.aud-tab'));
  const panels = Array.from(document.querySelectorAll('.feature-panel'));

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.tab;
      tabs.forEach((t) => {
        const active = t === tab;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', String(active));
      });
      panels.forEach((panel) => {
        panel.hidden = panel.id !== `panel-${target}`;
      });
    });
  });

  const menuBtn = document.getElementById('btn-mobile-menu');
  const drawer = document.getElementById('mobile-drawer');
  const header = document.querySelector('.site-header');
  if (menuBtn && drawer) {
    const setMenuOpen = (isOpen) => {
      drawer.hidden = !isOpen;
      menuBtn.setAttribute('aria-expanded', String(isOpen));
      menuBtn.textContent = isOpen ? 'Close' : 'Menu';
    };

    setMenuOpen(false);

    menuBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      setMenuOpen(drawer.hidden);
    });

    drawer.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => setMenuOpen(false));
    });

    document.addEventListener('click', (event) => {
      if (!drawer.hidden && header && !header.contains(event.target)) {
        setMenuOpen(false);
      }
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !drawer.hidden) {
        setMenuOpen(false);
        menuBtn.focus();
      }
    });
  }
})();
