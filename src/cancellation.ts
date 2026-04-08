export function cancelCheck(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}

export function waitForAbortableDelay(delayMs: number, signal?: AbortSignal): Promise<boolean> {
  if (delayMs <= 0) {
    return Promise.resolve(!cancelCheck(signal));
  }

  if (!signal) {
    return new Promise((resolve) => {
      setTimeout(() => resolve(true), delayMs);
    });
  }

  if (signal.aborted) {
    return Promise.resolve(false);
  }

  return new Promise<boolean>((resolve) => {
    const timeoutId = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, delayMs);

    const onAbort = () => {
      clearTimeout(timeoutId);
      signal.removeEventListener('abort', onAbort);
      resolve(false);
    };

    signal.addEventListener('abort', onAbort, { once: true });
  });
}
