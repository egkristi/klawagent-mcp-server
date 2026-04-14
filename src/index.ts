import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

import { spawn } from "child_process";
import * as path from "path";
import * as os from "os";

const server = new Server(
  {
    name: "klawagent-mcp-server",
    version: "1.0.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// Configuration from environment
const KLAWAGENT_CLI = process.env.KLAWAGENT_CLI_PATH || "klawagent-client";
const KLAWAGENT_RELAY = process.env.KLAWAGENT_RELAY || "localhost:8080";
const KLAWAGENT_TOKEN = process.env.KLAWAGENT_TOKEN || "";
const KLAWAGENT_KEY = process.env.KLAWAGENT_KEY || "";

function runKlawAgentCommand(agentId: string, action: string, cmd: string, filePath: string, data: string): Promise<any> {
    return new Promise((resolve, reject) => {
        const args = [
            "-relay", KLAWAGENT_RELAY,
            "-id", agentId,
            "-action", action,
            "-output", "json"
        ];
        
        if (cmd) {
            args.push("-cmd", cmd);
        }
        if (filePath) {
            args.push("-path", filePath);
        }
        if (data) {
            args.push("-data", data);
        }
        if (KLAWAGENT_TOKEN) {
            args.push("-token", KLAWAGENT_TOKEN);
        }
        if (KLAWAGENT_KEY) {
            args.push("-key", KLAWAGENT_KEY);
        }
        
        const child = spawn(KLAWAGENT_CLI, args);
        
        let stdout = "";
        let stderr = "";
        
        child.stdout.on("data", (chunk) => {
            stdout += chunk;
        });
        
        child.stderr.on("data", (chunk) => {
            stderr += chunk;
        });
        
        child.on("close", (code) => {
            if (code !== 0 && stdout.trim() === "") {
                return reject(new Error(`Process exited with code ${code}: ${stderr}`));
            }
            
            try {
                // Attempt to parse JSON output
                const lines = stdout.trim().split("\n");
                const lastLine = lines[lines.length - 1];
                const result = JSON.parse(lastLine);
                resolve(result);
            } catch (e) {
                // If parsing fails, just return raw output
                resolve({
                    stdout: stdout,
                    stderr: stderr,
                    exitCode: code
                });
            }
        });
        
        child.on("error", (err) => {
            reject(err);
        });
    });
}

// Setup tools
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "klaw_execute",
        description: "Securely execute a shell command on a remote KlawAgent.",
        inputSchema: {
          type: "object",
          properties: {
            agentId: { type: "string", description: "Target agent ID (e.g., 'prod-server-1')" },
            command: { type: "string", description: "Command to execute (e.g., 'ls -la /var/log')" }
          },
          required: ["agentId", "command"],
        },
      },
      {
        name: "klaw_read",
        description: "Securely read a file from a remote KlawAgent.",
        inputSchema: {
          type: "object",
          properties: {
            agentId: { type: "string", description: "Target agent ID" },
            path: { type: "string", description: "Absolute file path to read" }
          },
          required: ["agentId", "path"],
        },
      },
      {
        name: "klaw_write",
        description: "Securely write data to a file on a remote KlawAgent.",
        inputSchema: {
          type: "object",
          properties: {
            agentId: { type: "string", description: "Target agent ID" },
            path: { type: "string", description: "Absolute file path to write to" },
            content: { type: "string", description: "Content to write to the file" }
          },
          required: ["agentId", "path", "content"],
        },
      }
    ],
  };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const agentId = args?.agentId as string;
  
  if (!agentId) {
      return { content: [{ type: "text", text: "Missing required agentId parameter" }], isError: true };
  }

  try {
    let result: any;
    
    if (name === "klaw_execute") {
      result = await runKlawAgentCommand(agentId, "execute", args?.command as string, "", "");
    } 
    else if (name === "klaw_read") {
      result = await runKlawAgentCommand(agentId, "read", "", args?.path as string, "");
    } 
    else if (name === "klaw_write") {
      result = await runKlawAgentCommand(agentId, "write", "", args?.path as string, args?.content as string);
    }
    else {
        return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
    }
    
    let displayText = "";
    if (result.policy) {
        displayText += `Policy: ${result.policy} (Rule: ${result.policyRule || 'none'}, ${result.durationMs}ms)\n`;
        displayText += `Exit Code: ${result.exitCode}\n\n`;
        
        if (result.stdout) {
            displayText += `[STDOUT]\n${result.stdout}\n`;
        }
        if (result.stderr) {
            displayText += `[STDERR]\n${result.stderr}\n`;
        }
        if (result.error) {
            displayText += `[ERROR]\n${result.error}\n`;
        }
    } else {
        displayText = `Raw Output:\n${result.stdout}\n${result.stderr}`;
    }
    
    return { content: [{ type: "text", text: displayText.trim() }] };
    
  } catch (error: any) {
    return {
      content: [{ type: "text", text: `Error executing KlawAgent RPC: ${error.message}` }],
      isError: true,
    };
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write("KlawAgent MCP server running on stdio\n");
}

main().catch((error) => {
  process.stderr.write(`Fatal error in main(): ${error}\n`);
  process.exit(1);
});
