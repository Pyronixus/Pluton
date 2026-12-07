import { promises as fs } from 'node:fs';

export async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if ((code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES') || attempt >= 10) throw error;
      await new Promise<void>((resolve) => setTimeout(resolve, (attempt + 1) * 50));
    }
  }
}
