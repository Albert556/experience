#!/usr/bin/env node
import readline from 'node:readline';
import { DevicePool } from './lib/device-pool.mjs';
import { runPreflightProbe } from './lib/env-probe.mjs';
import { AccountPool } from './lib/account-pool.mjs';
import { makeContactSheet } from './lib/contact-sheet.mjs';
import { recordVerification, queryDeltaVerification } from './lib/verify-ledger.mjs';

const SERVER_INFO = {
  name: 'hmos-verify-broker',
  version: '1.0.0'
};

const devicePool = new DevicePool();
const accountPool = new AccountPool();

const TOOLS = [
  {
    name: 'device_pool_list',
    description: '列出当前在线的 HarmonyOS 物理真机、本地模拟器与 Android 联调机，并返回各自能力层级（L3_UI_EMU / L4_HMOS_PHYSICAL / L4_ANDROID_PEER）与租约占用状态。',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: 'device_lease_acquire',
    description: '申请一台设备的短时互斥租约（默认 180 秒，硬上限 600 秒）。申请 L3_UI_EMU 时自动优先分配本地模拟器，把物理真机留给 L4 专项任务。执行完确定性测试后必须立刻释放。',
    inputSchema: {
      type: 'object',
      properties: {
        capability: {
          type: 'string',
          enum: ['L3_UI_EMU', 'L4_HMOS_PHYSICAL', 'L4_ANDROID_PEER'],
          description: '所需设备能力层级；常规 UI/RDB/断点测试请传 L3_UI_EMU，硬件强依赖专项传 L4_HMOS_PHYSICAL。'
        },
        deviceId: {
          type: 'string',
          description: '可选，显式指定目标设备序列号或名称。'
        },
        owner: {
          type: 'string',
          description: '申请方标识（如会话或子任务名称）。'
        },
        purpose: {
          type: 'string',
          description: '本次短时租约执行的确定性验证任务简述。'
        },
        ttlSeconds: {
          type: 'integer',
          minimum: 15,
          maximum: 600,
          description: '租约时长（秒），默认 180，最大 600。'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'device_lease_release',
    description: '立即释放已持有的设备租约，让其他并行 Agent 接入设备池。',
    inputSchema: {
      type: 'object',
      properties: {
        leaseId: { type: 'string', description: 'acquire 返回的 leaseId。' },
        deviceId: { type: 'string', description: '可选，按设备序列号释放。' },
        force: { type: 'boolean', description: '可选，强制按 deviceId 释放残留锁。' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'env_preflight_probe',
    description: '3 秒并发探测测试环境关键接口、索引状态与 TLS 证书健康度，提前标出 ENV_BLOCKED 外部阻塞项，避免真机反复点击碰壁。严禁探测生产域名。',
    inputSchema: {
      type: 'object',
      properties: {
        configPath: {
          type: 'string',
          description: '可选，测试环境探针配置文件（env-probe.config.json）绝对路径。'
        },
        allowedHosts: {
          type: 'array',
          items: { type: 'string' },
          description: '可选，额外放行的内网测试主机白名单（支持 *.domain 通配）。'
        },
        probes: {
          type: 'array',
          description: '可选，内联探测项列表。',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              url: { type: 'string' },
              method: { type: 'string' },
              headers: { type: 'object' },
              body: {},
              expectStatus: {
                oneOf: [
                  { type: 'integer' },
                  { type: 'array', items: { type: 'integer' } }
                ]
              },
              expectNonEmptyArrayPath: { type: 'string' },
              forbidBodyContains: { type: 'array', items: { type: 'string' } },
              timeoutMs: { type: 'integer' }
            },
            required: ['url']
          }
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'account_lease_acquire',
    description: '【可选工具：仅在使用静态测试账号/会话池时需要；无账号 App 或支持动态注册临时账号的项目可直接跳过】从本地测试凭证文件（.json / .jsonl / .jsonl.gz）原子化互斥租用一组互不冲突的测试身份（支持 token / password / otp / cookie / guest 任意凭证类型），防止多 Agent 并发串数据。',
    inputSchema: {
      type: 'object',
      properties: {
        sourcePath: {
          type: 'string',
          description: '本地测试凭证/会话池文件绝对路径（.json / .jsonl / .jsonl.gz，必须位于仓库外或受 .gitignore 忽略）。'
        },
        roles: {
          type: 'array',
          items: { type: 'string' },
          description: '本次测试所需的角色或标签列表（如 ["member", "admin"]、["buyer", "seller"] 或 ["general"]）。'
        },
        owner: { type: 'string', description: '租用方标识。' },
        ttlSeconds: { type: 'integer', minimum: 30, maximum: 1800, description: '租约时长（秒），默认 300。' },
        includeSecrets: {
          type: 'boolean',
          description: '是否返回明文凭据（identifier 与 credentials，如 accessToken/password/otpCode/cookie）供自动化运行时注入；默认 false 仅返回脱敏标识。'
        },
        includeRawPhone: {
          type: 'boolean',
          description: '向后兼容别名，等价于 includeSecrets。'
        }
      },
      required: ['sourcePath'],
      additionalProperties: false
    }
  },
  {
    name: 'account_lease_release',
    description: '释放之前租用的测试账号组，归还给并发账号池。',
    inputSchema: {
      type: 'object',
      properties: {
        leaseGroupId: { type: 'string', description: 'acquire 返回的 leaseGroupId。' },
        accountId: { type: 'string', description: '可选，按单个 accountId 释放。' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'visual_make_contact_sheet',
    description: '将 2～9 张 UI 截图缩放、按需遮盖顶部状态栏并拼接为 1 张带编号与标签的网格图（Contact Sheet），可将视觉审查 Token 降低 75% 以上。',
    inputSchema: {
      type: 'object',
      properties: {
        images: {
          type: 'array',
          minItems: 1,
          maxItems: 9,
          items: {
            oneOf: [
              { type: 'string' },
              {
                type: 'object',
                properties: {
                  path: { type: 'string' },
                  label: { type: 'string' }
                },
                required: ['path']
              }
            ]
          },
          description: '待拼接的截图路径或 { path, label } 对象数组（建议每批 4～6 张）。'
        },
        outputPath: {
          type: 'string',
          description: '输出拼图 PNG 的绝对路径（必须放在 /tmp/ 目录下）。'
        },
        tileWidth: {
          type: 'integer',
          minimum: 240,
          maximum: 640,
          description: '单格目标宽度（px），默认 420。'
        },
        columns: {
          type: 'integer',
          minimum: 0,
          maximum: 4,
          description: '列数（0 表示自动：≤4 张用 2 列，5～9 张用 3 列）。'
        },
        redactTopStatusBarPx: {
          type: 'integer',
          minimum: 0,
          description: '可选，将每张图顶部指定像素高度涂黑脱敏（如去除通知栏/运营商敏感信息）。'
        }
      },
      required: ['images', 'outputPath'],
      additionalProperties: false
    }
  },
  {
    name: 'verify_ledger_record',
    description: '向目标项目的增量验证账本（.verify-ledger.json）记录某模块在 L1/L2/L3/L4 的验证结果、Commit SHA 与监控路径，支撑后续增量复用。',
    inputSchema: {
      type: 'object',
      properties: {
        projectRoot: { type: 'string', description: '目标项目根目录绝对路径。' },
        module: { type: 'string', description: '业务模块名称（如 auth、order_checkout、chat）。' },
        layer: { type: 'string', enum: ['L1', 'L2', 'L3', 'L4'] },
        commitSha: { type: 'string', description: '当前验证对应的 Git Commit 短哈希。' },
        status: { type: 'string', enum: ['PASS', 'FAIL', 'ENV_BLOCKED', 'UNVERIFIED'] },
        watchedPaths: {
          type: 'array',
          items: { type: 'string' },
          description: '该模块关联的源码路径前缀列表（用于后续 git diff 影响面判定）。'
        },
        evidence: { type: 'string', description: '简洁证据摘要（如通过用例数、探针结论；严禁含敏感信息）。' },
        notes: { type: 'string', description: '可选备注。' }
      },
      required: ['projectRoot', 'module', 'layer', 'commitSha', 'status'],
      additionalProperties: false
    }
  },
  {
    name: 'verify_ledger_query',
    description: '基于本次 git diff 变更文件列表查询增量验证账本，精确区分哪些模块可直接复用历史通过结论（REUSED）、哪些必须增量重测（RERUN）、哪些属外部阻塞（ENV_BLOCKED）。',
    inputSchema: {
      type: 'object',
      properties: {
        projectRoot: { type: 'string', description: '目标项目根目录绝对路径。' },
        changedFiles: {
          type: 'array',
          items: { type: 'string' },
          description: '相对项目根目录的变更文件路径列表（来自 git diff --name-only）。'
        },
        sharedTriggerPaths: {
          type: 'array',
          items: { type: 'string' },
          description: '可选，触发全模块回归的共享底座路径前缀。'
        },
        modules: {
          type: 'array',
          items: { type: 'string' },
          description: '可选，仅过滤指定模块。'
        }
      },
      required: ['projectRoot'],
      additionalProperties: false
    }
  }
];

async function dispatchTool(name, args = {}) {
  switch (name) {
    case 'device_pool_list':
      return devicePool.listPool();
    case 'device_lease_acquire':
      return devicePool.acquire(args);
    case 'device_lease_release':
      return devicePool.release(args);
    case 'env_preflight_probe':
      return await runPreflightProbe(args);
    case 'account_lease_acquire':
      return accountPool.acquire(args);
    case 'account_lease_release':
      return accountPool.release(args);
    case 'visual_make_contact_sheet':
      return makeContactSheet(args);
    case 'verify_ledger_record':
      return recordVerification(args);
    case 'verify_ledger_query':
      return queryDeltaVerification(args);
    default:
      throw new Error(`未知工具: ${name}`);
  }
}

function sendJson(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

async function handleRequest(msg) {
  const { id, method, params } = msg || {};

  // Notifications have no id and expect no response
  if (id === undefined || id === null) {
    return;
  }

  try {
    if (method === 'initialize') {
      const clientVersion = params && typeof params.protocolVersion === 'string'
        ? params.protocolVersion
        : '2024-11-05';
      sendJson({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: clientVersion,
          capabilities: {
            tools: { listChanged: false }
          },
          serverInfo: SERVER_INFO
        }
      });
      return;
    }

    if (method === 'ping') {
      sendJson({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      sendJson({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params && params.name;
      const toolArgs = (params && params.arguments) || {};
      try {
        const result = await dispatchTool(toolName, toolArgs);
        sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
            isError: false
          }
        });
      } catch (toolErr) {
        sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  error: toolErr instanceof Error ? toolErr.message : String(toolErr)
                }, null, 2)
              }
            ],
            isError: true
          }
        });
      }
      return;
    }

    sendJson({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: `Method not found: ${method}`
      }
    });
  } catch (err) {
    sendJson({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32603,
        message: err instanceof Error ? err.message : String(err)
      }
    });
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity
});

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    process.stderr.write(`[hmos-verify-broker] invalid JSON input: ${err.message}\n`);
    sendJson({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' }
    });
    return;
  }
  handleRequest(parsed).catch((err) => {
    process.stderr.write(`[hmos-verify-broker] unhandled error: ${err.stack || err}\n`);
  });
});

rl.on('close', () => {
  process.exit(0);
});
