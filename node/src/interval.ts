/**
 * Shared unref'd periodic task runner used by background workers and GrantExpirationReaper.
 */
export class IntervalRunner {
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly name: string,
    private readonly task: () => Promise<unknown>
  ) {}

  start(intervalMs: number) {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.task().catch((err) => {
        console.error(JSON.stringify({ level: "error", msg: `${this.name} failed`, error: String(err) }));
      });
    }, intervalMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
