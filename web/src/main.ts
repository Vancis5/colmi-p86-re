if (!(window as Window & { __IS_PHONE__?: boolean }).__IS_PHONE__) {
  Promise.all([import('svelte'), import('./app.css'), import('./App.svelte')]).then(
    ([{ mount }, , { default: App }]) => {
      mount(App, { target: document.getElementById('app')! });
    },
  );
}
