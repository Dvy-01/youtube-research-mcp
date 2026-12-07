import { config as dotenv } from 'dotenv';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Claude Desktop need not launch with the repository as its working directory.
dotenv({ path: join(dirname(fileURLToPath(import.meta.url)), '..', '.env'), quiet: true });

export interface Config { apiKey?: string; clientPath?: string; home: string }
export function config(): Config {
  return { apiKey: process.env.YT_API_KEY?.trim() || undefined,
    clientPath: process.env.GOOGLE_OAUTH_CLIENT_JSON,
    home: process.env.YT_RESEARCH_HOME || join(homedir(), '.youtube-research-mcp') };
}
