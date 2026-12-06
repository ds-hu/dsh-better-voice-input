/**
 * Settings page (placeholder): the browser half registers the bundle's own
 * configuration page from `plugins.bundle.config`.
 */
window.__ModuleLoader__.load({
  id: '@ds-hu/dsh-bvi-service',
  factory: (require) => {
    const react = require('react');
    void react;
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        void ctx;
      },
    };
  },
});
