/**
 * CodeMirror 6, syntax-highlighted, editable and saveable (§6).
 *
 * Saving carries the mtime the editor loaded. A mismatch means someone else
 * wrote the file meanwhile, and the server refuses with STALE_WRITE — at which
 * point the user is offered Overwrite / Save a copy / Discard rather than
 * having one of the two versions silently win.
 */

import { useEffect, useRef, useState } from 'react';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  HighlightStyle,
  syntaxHighlighting,
  bracketMatching,
  indentOnInput,
} from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { ApiError, api } from '../../api/client.ts';
import { useUi } from '../../store/ui.ts';
import { useBrowse } from '../../store/browse.ts';

/** The drafting palette, applied to syntax rather than a stock theme. */
const landropHighlight = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--cyano)', fontWeight: '500' },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--signal)' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: 'var(--ink-muted)' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--cyano)' },
  { tag: [tags.function(tags.variableName), tags.definition(tags.variableName)], color: 'var(--ink)' },
  { tag: [tags.typeName, tags.className], color: 'var(--cyano)' },
  { tag: tags.propertyName, color: 'var(--ink)' },
  { tag: tags.heading, color: 'var(--ink)', fontWeight: '600' },
  { tag: tags.link, color: 'var(--cyano)', textDecoration: 'underline' },
]);

const landropTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: 'var(--text-sm)',
    backgroundColor: 'var(--panel)',
    color: 'var(--ink)',
  },
  '.cm-content': { fontFamily: 'var(--font-data)', caretColor: 'var(--cyano)' },
  '.cm-gutters': {
    backgroundColor: 'var(--ground)',
    color: 'var(--ink-muted)',
    border: 'none',
    borderRight: '1px solid var(--rule)',
    fontFamily: 'var(--font-data)',
  },
  '.cm-activeLine': { backgroundColor: 'var(--row-hover)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--row-hover)' },
  '.cm-cursor': { borderLeftColor: 'var(--cyano)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-selectionBackground, ::selection': { backgroundColor: 'var(--cyano-wash) !important' },
});

/** Language support is imported on demand — none of it is in the initial bundle. */
async function languageFor(ext: string): Promise<Extension | null> {
  switch (ext) {
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'jsx':
      return (await import('@codemirror/lang-javascript')).javascript({ jsx: true });
    case 'ts':
    case 'tsx':
      return (await import('@codemirror/lang-javascript')).javascript({
        jsx: true,
        typescript: true,
      });
    case 'json':
    case 'jsonc':
      return (await import('@codemirror/lang-json')).json();
    case 'md':
    case 'markdown':
      return (await import('@codemirror/lang-markdown')).markdown();
    case 'html':
    case 'htm':
      return (await import('@codemirror/lang-html')).html();
    case 'css':
    case 'scss':
      return (await import('@codemirror/lang-css')).css();
    case 'py':
      return (await import('@codemirror/lang-python')).python();
    default:
      return null;
  }
}

interface Props {
  root: string;
  path: string;
  ext: string;
  onDirtyChange(dirty: boolean): void;
  registerSave(save: (() => void) | null): void;
}

export function TextEditor({ root, path, ext, onDirtyChange, registerSave }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const loadedMtime = useRef(0);
  const original = useRef('');
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [message, setMessage] = useState('');
  const toast = useUi((state) => state.toast);
  const refresh = useBrowse((state) => state.refresh);

  useEffect(() => {
    let cancelled = false;

    async function save(policy: 'check' | 'force' = 'check') {
      const editor = view.current;
      if (!editor) return;
      const content = editor.state.doc.toString();
      try {
        const result = await api.saveText({
          root,
          path,
          content,
          // Forcing sends the mtime the server currently reports, which is what
          // "Overwrite" means: I have seen the conflict and I still mean it.
          expectedMtime:
            policy === 'force'
              ? (await api.text(root, path)).mtime
              : loadedMtime.current,
        });
        loadedMtime.current = result.mtime;
        original.current = content;
        onDirtyChange(false);
        toast('Saved');
        void refresh();
      } catch (error) {
        if (error instanceof ApiError && error.code === 'STALE_WRITE') {
          // §6: Overwrite / Save a copy / Discard.
          const choice = window.prompt(
            `${path} changed on disk since you opened it.\n\n` +
              'Type "overwrite" to replace it, "copy" to save alongside, or leave blank to discard your changes.',
            '',
          );
          if (choice === 'overwrite') return save('force');
          if (choice === 'copy') {
            const dot = path.lastIndexOf('.');
            const copyPath =
              dot > 0 ? `${path.slice(0, dot)} (copy)${path.slice(dot)}` : `${path} (copy)`;
            try {
              // Create it, then write into it.
              const dir = copyPath.includes('/')
                ? copyPath.slice(0, copyPath.lastIndexOf('/'))
                : '';
              const name = copyPath.slice(copyPath.lastIndexOf('/') + 1);
              await api.newfile({ dest: { root, path: dir }, name });
              const fresh = await api.text(root, copyPath);
              await api.saveText({
                root,
                path: copyPath,
                content,
                expectedMtime: fresh.mtime,
              });
              toast(`Saved a copy as ${name}`);
              void refresh();
            } catch (cause) {
              toast((cause as Error).message, { tone: 'error' });
            }
            return;
          }
          toast('Changes discarded.');
          return;
        }
        toast((error as Error).message, { tone: 'error' });
      }
    }

    void (async () => {
      try {
        const file = await api.text(root, path);
        if (cancelled || !host.current) return;

        loadedMtime.current = file.mtime;
        original.current = file.content;

        const language = await languageFor(ext);
        if (cancelled || !host.current) return;

        const extensions: Extension[] = [
          lineNumbers(),
          history(),
          bracketMatching(),
          indentOnInput(),
          highlightActiveLine(),
          syntaxHighlighting(landropHighlight),
          landropTheme,
          EditorView.lineWrapping,
          keymap.of([
            {
              key: 'Mod-s',
              run: () => {
                void save();
                return true;
              },
            },
            ...defaultKeymap,
            ...historyKeymap,
            indentWithTab,
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              onDirtyChange(update.state.doc.toString() !== original.current);
            }
          }),
        ];
        if (language) extensions.push(language);

        view.current = new EditorView({
          state: EditorState.create({ doc: file.content, extensions }),
          parent: host.current,
        });
        registerSave(() => void save());
        setStatus('ready');
      } catch (error) {
        if (cancelled) return;
        setStatus('error');
        setMessage((error as Error).message);
      }
    })();

    return () => {
      cancelled = true;
      registerSave(null);
      view.current?.destroy();
      view.current = null;
    };
  }, [root, path, ext, onDirtyChange, registerSave, toast, refresh]);

  if (status === 'error') {
    return (
      <div className="empty">
        <p>{message}</p>
      </div>
    );
  }

  return <div className="editor-host" ref={host} aria-label={`Editing ${path}`} />;
}
