import { useUi } from '../store/ui.ts';
import { actions } from '../lib/actions.ts';

/**
 * §8: a control names exactly what happens and keeps that name through the
 * flow — the button says Move, the toast says Moved. Toasts that carry an undo
 * live for the full 30-second window (§5); everything else clears in four.
 */
export function Toasts() {
  const toasts = useUi((state) => state.toasts);
  const dismiss = useUi((state) => state.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className="toast" data-tone={toast.tone}>
          <span>{toast.message}</span>
          {toast.undoJobId && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                dismiss(toast.id);
                void actions.undo(toast.undoJobId as string);
              }}
            >
              Undo
            </button>
          )}
          <button
            type="button"
            className="btn btn--icon"
            aria-label="Dismiss"
            onClick={() => dismiss(toast.id)}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
