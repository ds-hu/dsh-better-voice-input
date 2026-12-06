/**
 * Hold-to-talk component (placeholder): long-press gesture, overlay and audio
 * capture register into `conversation.input.overlay`.
 */
window.__ModuleLoader__.load({
  id: '@ds-hu/dsh-bvi-input',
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
