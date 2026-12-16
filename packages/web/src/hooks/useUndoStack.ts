import { useCallback, useRef, useState } from 'react';

export const UNDO_LIMIT = 100;

export interface UndoEntry {
  id: string;
  label: string;
  undo: () => Promise<void> | void;
  redo: () => Promise<void> | void;
}

export interface UndoStackState {
  undo: UndoEntry[];
  redo: UndoEntry[];
}

export function pushUndoEntry(
  stack: UndoStackState,
  entry: UndoEntry,
  limit = UNDO_LIMIT,
): UndoStackState {
  const nextUndo = [...stack.undo, entry];
  if (nextUndo.length > limit) {
    nextUndo.splice(0, nextUndo.length - limit);
  }
  return {
    undo: nextUndo,
    redo: [],
  };
}

export function useUndoStack(limit = UNDO_LIMIT) {
  const [stack, setStack] = useState<UndoStackState>({ undo: [], redo: [] });
  const stackRef = useRef<UndoStackState>(stack);
  stackRef.current = stack;
  const busyRef = useRef<boolean>(false);

  const push = useCallback(
    (entry: UndoEntry) => {
      setStack((prev) => pushUndoEntry(prev, entry, limit));
    },
    [limit],
  );

  const clear = useCallback(() => {
    setStack({ undo: [], redo: [] });
  }, []);

  const performUndo = useCallback(async (): Promise<UndoEntry | null> => {
    if (busyRef.current) return null;
    const current = stackRef.current;
    const entry = current.undo[current.undo.length - 1];
    if (!entry) return null;
    busyRef.current = true;
    try {
      await entry.undo();
      setStack((prev) => {
        const idx = prev.undo.findIndex((e) => e.id === entry.id);
        if (idx === -1) return prev;
        return {
          undo: prev.undo.slice(0, idx),
          redo: [...prev.redo, entry].slice(-limit),
        };
      });
      return entry;
    } finally {
      busyRef.current = false;
    }
  }, [limit]);

  const performRedo = useCallback(async (): Promise<UndoEntry | null> => {
    if (busyRef.current) return null;
    const current = stackRef.current;
    const entry = current.redo[current.redo.length - 1];
    if (!entry) return null;
    busyRef.current = true;
    try {
      await entry.redo();
      setStack((prev) => {
        const idx = prev.redo.findIndex((e) => e.id === entry.id);
        if (idx === -1) return prev;
        return {
          undo: [...prev.undo, entry].slice(-limit),
          redo: prev.redo.slice(0, idx),
        };
      });
      return entry;
    } finally {
      busyRef.current = false;
    }
  }, [limit]);

  return {
    canUndo: stack.undo.length > 0,
    canRedo: stack.redo.length > 0,
    undoCount: stack.undo.length,
    redoCount: stack.redo.length,
    latestUndoLabel: stack.undo[stack.undo.length - 1]?.label ?? null,
    push,
    clear,
    performUndo,
    performRedo,
  };
}
