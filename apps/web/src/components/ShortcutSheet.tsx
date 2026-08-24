import { SHORTCUT_GROUPS } from '../hooks/useKeyboard.ts';
import { useUi } from '../store/ui.ts';

/** §6: the full shortcut set, discoverable via `?`. */
export function ShortcutSheet() {
  const open = useUi((state) => state.shortcutsOpen);
  const setOpen = useUi((state) => state.setShortcutsOpen);

  if (!open) return null;

  return (
    <div className="overlay" onMouseDown={() => setOpen(false)}>
      <div
        className="overlay-panel dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="overlay-head">
          <h2>Keyboard shortcuts</h2>
          <button type="button" className="btn" onClick={() => setOpen(false)}>
            Close
          </button>
        </div>

        <div className="overlay-body">
          <div className="shortcut-grid">
            {SHORTCUT_GROUPS.map((group) => (
              <section key={group.title}>
                <span className="eyebrow">{group.title}</span>
                {group.rows.map((row) => (
                  <div key={row.keys} className="shortcut-row">
                    <span>{row.description}</span>
                    <kbd>{row.keys}</kbd>
                  </div>
                ))}
              </section>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
