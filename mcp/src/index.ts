#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createServer } from "./server.ts";

// Standard output belongs to the protocol, so problems go to standard error.
serveStdio(createServer, { onerror: (error) => console.error(error) });
