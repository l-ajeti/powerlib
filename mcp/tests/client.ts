import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createInterface } from "node:readline";

/** Until 2025 a connection starts with a handshake. Since 2026 every request says which version it speaks. */
export type ProtocolVersion = "2025-11-25" | "2026-07-28";

export interface Answer {
  readonly text: string;
  readonly isError: boolean;
}

type Message = { id?: number; result?: Record<string, unknown>; error?: { code: number; message: string } };

export const CLIENT_INFO = { name: "test", version: "1" };

/** A minimal MCP client that starts the server the way an AI app does. */
export class Client {
  readonly #server: ChildProcessWithoutNullStreams;
  readonly #version: ProtocolVersion;
  readonly #waiting = new Map<number, (message: Message) => void>();
  readonly #ended: Promise<number | null>;
  #nextId = 1;
  /** Everything the server wrote that is not a protocol message. There should be nothing. */
  readonly noise: string[] = [];

  private constructor(version: ProtocolVersion, command: string, args: readonly string[], folder?: string) {
    this.#version = version;
    this.#server = spawn(command, args, { stdio: "pipe", cwd: folder });
    this.#ended = new Promise((resolve) => this.#server.once("exit", resolve));
    this.#server.stderr.on("data", (data) => this.noise.push(String(data)));
    createInterface({ input: this.#server.stdout }).on("line", (line) => {
      try {
        const message = JSON.parse(line) as Message;
        this.#waiting.get(message.id!)?.(message);
      } catch {
        this.noise.push(line);
      }
    });
  }

  static async start(version: ProtocolVersion, command: string, args: readonly string[], folder?: string): Promise<Client> {
    const client = new Client(version, command, args, folder);
    if (version === "2025-11-25") {
      await client.request("initialize", { protocolVersion: version, capabilities: {}, clientInfo: CLIENT_INFO });
      client.#send({ method: "notifications/initialized" });
    }
    return client;
  }

  async request(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.#nextId++;
    const meta = {
      "io.modelcontextprotocol/protocolVersion": this.#version,
      "io.modelcontextprotocol/clientInfo": CLIENT_INFO,
      "io.modelcontextprotocol/clientCapabilities": {},
    };
    const answer = new Promise<Message>((resolve) => this.#waiting.set(id, resolve));
    this.#send({ id, method, params: this.#version === "2026-07-28" ? { ...params, _meta: meta } : params });
    const ended = this.#ended.then((code): Message => {
      return { error: { code: code ?? 0, message: `the server ended during ${method}` } };
    });
    const { result, error } = await Promise.race([answer, ended]);
    if (error) throw new Error(`${error.code}: ${error.message}`);
    return result!;
  }

  async call(name: string, args: unknown): Promise<Answer> {
    const { content, isError = false } = await this.request("tools/call", { name, arguments: args });
    return { text: (content as Array<{ text: string }>).map(({ text }) => text).join("\n"), isError: isError as boolean };
  }

  /** Closes standard input, which is how an app tells the server to stop. Returns the exit code. */
  async stop(): Promise<number | null> {
    this.#server.stdin.end();
    return this.#ended;
  }

  #send(message: object): void {
    this.#server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  }
}
