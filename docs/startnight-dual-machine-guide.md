# StarNight 双机协同与持久化注册中心启动指南（场景 2 & 场景 3）

> 适用场景：局域网（LAN）或 Tailscale 组网下的两台电脑，**零外部依赖**（仅需 Node 18+）。

## 1. 在主电脑启动 Coordinator（含持久化注册中心 + 磁盘产物仓库）

```bash
export STARNIGHT_CLUSTER_TOKEN="replace-with-random-secret"
node scripts/start-coordinator.mjs \
  --host 0.0.0.0 \
  --port 8787 \
  --state-file .starnight/registry.json \
  --artifact-dir .starnight/artifacts
```

- 注册信息与信任状态通过 `FileRegistryStore` 原子写入 `.starnight/registry.json`，重启不丢失。
- 产物按 SHA-256 不可变落盘在 `.starnight/artifacts/<sha256>`，上传与下载均强校验哈希。
- 公网环境下不要直接暴露 `8787` 端口，建议仅绑定 Tailscale 或内网网卡 IP。

## 2. 在第二台电脑启动 Worker 节点

```bash
export STARNIGHT_CLUSTER_TOKEN="replace-with-random-secret"
node scripts/start-worker.mjs \
  --coordinator http://<主电脑IP或Tailscale-IP>:8787 \
  --worker-id win-home \
  --tags os:win,has:excel \
  --data-keys q4-pdfs
```

- 新注册的 Worker 节点默认 `trust: 'unverified'`。
- 每 10 秒发送一次心跳，每 3 秒轮询认领匹配的任务，完成后将结果以 SHA-256 `ArtifactRef` 回传主节点。
- 可加 `--once` 参数做单次联通性探测后退出。

## 3. 快速验证命令

```bash
# 查看在线节点
curl -H "Authorization: Bearer $STARNIGHT_CLUSTER_TOKEN" \
  "http://127.0.0.1:8787/registry/nodes?kind=worker-node"

# 派发带数据本地性偏好的任务
curl -X POST http://127.0.0.1:8787/tasks/submit \
  -H "Authorization: Bearer $STARNIGHT_CLUSTER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"requiredTags":["has:excel"],"preferredDataKeys":["q4-pdfs"],"resourceKey":"batch:q4-pdfs"}'
```

## 4. 安全提醒

1. **务必设置 `STARNIGHT_CLUSTER_TOKEN`**，否则任意可达该端口的设备都可注册或调用接口。
2. 节点间仅通过 `ArtifactRef`（URI + SHA-256）交换大文件元数据，不在控制面传输正文。
3. 终态任务（`COMPLETED / FAILED / CANCELED / REJECTED`）不可重开；重试或追改请提交新任务并沿用 `contextId`。
