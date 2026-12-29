/**
 * Shared unref'd periodic task runner used by background workers and GrantExpirationReaper.
 */
export class IntervalRunner {
  private timer?: NodeJS.Timeout;
  private inFlight = false;
  private currentPromise: Promise<unknown> | null = null;

  constructor(
    private readonly name: string,
    private readonly task: () => Promise<unknown>
  ) {}

  start(intervalMs: number) {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.inFlight) return;
      this.inFlight = true;
      const p = this.task()
        .catch((err) => {
          console.error(JSON.stringify({ level: "error", msg: `${this.name} failed`, error: String(err) }));
        })
        .finally(() => {
          this.inFlight = false;
          this.currentPromise = null;
        });
      this.currentPromise = p;
    }, intervalMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async waitForIdle(timeoutMs = 5_000): Promise<void> {
    if (!this.currentPromise) return;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.currentPromise,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
