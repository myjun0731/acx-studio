---
name: kubernetes-patterns
description: Kubernetes workload patterns, resource management, RBAC, probes, autoscaling, ConfigMap/Secret handling, and kubectl debugging for production-grade deployments. Use when writing or reviewing Kubernetes manifests, or debugging probes, RBAC, autoscaling, resource limits, or evicted pods.
metadata:
  hosts: [claude, codex]
  origin: ECC
---

# Kubernetes Patterns

Production-grade Kubernetes patterns for deploying, managing, and debugging workloads reliably.

## When to Activate

- Writing Kubernetes manifests (Deployments, Services, Gateway API/Ingress, Jobs)
- Configuring resource requests/limits, liveness/readiness probes
- Setting up RBAC, namespaces, or ServiceAccounts
- Managing configuration and secrets in K8s
- Debugging CrashLoopBackOff, OOMKilled, pending pods, or image pull errors
- Investigating pods that keep getting replaced with zero restarts (evictions, descheduler churn)
- Configuring HPA (Horizontal Pod Autoscaler) or PodDisruptionBudgets
- Reviewing K8s YAML for security or correctness

## When to Use

> Same as **When to Activate** above. This alias satisfies repo skill-format conventions. Use this skill any time you are writing, reviewing, or debugging Kubernetes YAML and workloads.

## How It Works

This skill provides **copy-pasteable, production-grade YAML patterns** and **kubectl debugging commands** organized by task:

1. **Deployment template** — A fully configured production `Deployment` with security context, rolling update strategy, all three probe types, resource limits, and environment injection from ConfigMap/Secret.
2. **Probes** — Decision table for startup vs liveness vs readiness, with correct `failureThreshold × periodSeconds` math.
3. **Services, Gateway API & Ingress** — ClusterIP, LoadBalancer, Gateway API (Gateway + HTTPRoute) with cert-manager, and legacy TLS Ingress.
4. **ConfigMaps & Secrets** — `envFrom`, file-mount, and external secrets guidance.
5. **Resource management** — Requests vs limits rules of thumb by workload type (web API, JVM, worker, sidecar).
6. **RBAC** — Least-privilege ServiceAccount → Role → RoleBinding chain.
7. **HPA & PDB** — Autoscaling and node-drain safety configurations.
8. **Jobs & CronJobs** — One-off and scheduled workload patterns with correct `restartPolicy`.
9. **kubectl cheatsheet** — Logs, exec, rollback, port-forward, dry-run, common error diagnosis, and pod churn (eviction) triage.
10. **Anti-patterns & checklist** — What NOT to do, and a security/reliability/observability checklist.

## Examples

See the reference files for complete, runnable examples. Quick references:

| Task | Jump to |
|------|---------|
| Full production Deployment YAML | [Core Workload Patterns](references/workloads-and-networking.md#core-workload-patterns) |
| Probe configuration | [Probes](references/workloads-and-networking.md#probes--liveness-readiness-startup) |
| RBAC least-privilege setup | [RBAC](references/config-resources-rbac.md#rbac--roles-and-serviceaccounts) |
| Debug a CrashLoopBackOff | [kubectl Debugging Cheatsheet](references/debugging.md#kubectl-debugging-cheatsheet) |
| Pods replaced with zero restarts | [Pod churn triage](references/debugging.md#pods-replaced-with-zero-restarts-churn) |
| Autoscaling | [HPA](references/scaling-and-jobs.md#horizontal-pod-autoscaler-hpa) |

---

## References

Detailed material lives in `references/`. Open only the file the task needs:

- [references/workloads-and-networking.md](references/workloads-and-networking.md) — production Deployment template, liveness/readiness/startup probes, Service types, Gateway API and Ingress with TLS. Read when writing a Deployment, probes, or exposing a service.
- [references/config-resources-rbac.md](references/config-resources-rbac.md) — ConfigMap and Secret handling, resource requests and limits, least-privilege RBAC patterns A and B. Read when configuring an app, sizing resources, or granting API access.
- [references/scaling-and-jobs.md](references/scaling-and-jobs.md) — HPA, PodDisruptionBudget, namespaces and multi-tenancy, Jobs and CronJobs. Read when scaling, planning maintenance, isolating tenants, or scheduling batch work.
- [references/debugging.md](references/debugging.md) — kubectl cheatsheet, common errors (CrashLoopBackOff, OOMKilled, ImagePullBackOff…), pod churn with zero restarts. Read when debugging a failing or evicted pod.

## Anti-Patterns

```yaml
# BAD: Using :latest tag — non-deterministic deployments
image: myapp:latest

# GOOD: Pin to a specific immutable tag (SHA or semver)
image: ghcr.io/org/myapp:1.4.2
# or
image: ghcr.io/org/myapp@sha256:abc123...

# ---

# BAD: Running as root
securityContext: {}    # Defaults to root

# GOOD: Non-root with explicit UID
securityContext:
  runAsNonRoot: true
  runAsUser: 1001

# ---

# BAD: No resource limits — one pod can starve the entire node
containers:
  - name: app
    image: myapp:1.0.0
    # No resources defined

# GOOD: Always set requests and limits
resources:
  requests:
    cpu: "100m"
    memory: "128Mi"
  limits:
    cpu: "500m"
    memory: "256Mi"

# ---

# BAD: Storing plaintext secrets in ConfigMaps
apiVersion: v1
kind: ConfigMap
data:
  DB_PASSWORD: "mysecretpassword"   # NEVER — use Secret or external secrets manager

# ---

# BAD: ClusterAdmin for application service accounts
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
roleRef:
  kind: ClusterRole
  name: cluster-admin    # Grants god-mode to your app

# ---

# BAD: minAvailable: 0 in PDB — defeats the purpose
spec:
  minAvailable: 0

# ---

# BAD: Descheduler enforcing a soft spread the scheduler cannot satisfy
topologySpreadConstraints:
  - maxSkew: 1
    topologyKey: kubernetes.io/hostname
    whenUnsatisfiable: ScheduleAnyway   # The scheduler only scores this
# ...plus a descheduler RemovePodsViolatingTopologySpreadConstraint with
# constraints: [DoNotSchedule, ScheduleAnyway], replicas close to the node count,
# and nodes near full on requests: every run evicts a pod, the replacement lands
# on a busy node again, and the next run evicts it. Pods churn all day.
# GOOD: let the descheduler enforce only DoNotSchedule (its default),
# or raise maxSkew / keep spare capacity so the spread is satisfiable

# ---

# BAD: restartPolicy: Always in a Job (causes infinite restart loop)
spec:
  restartPolicy: Always   # Use OnFailure or Never for Jobs
```

---

## Best Practices Checklist

### Security
- [ ] Container runs as non-root (`runAsNonRoot: true`, `runAsUser` set)
- [ ] `readOnlyRootFilesystem: true` with `emptyDir` for writable paths
- [ ] `allowPrivilegeEscalation: false`
- [ ] All capabilities dropped (`capabilities.drop: [ALL]`)
- [ ] Dedicated ServiceAccount per app, not `default`
- [ ] `automountServiceAccountToken: false` unless needed
- [ ] RBAC follows least privilege (use `Role`, not `ClusterRole` unless needed)
- [ ] Secrets managed via Sealed Secrets or External Secrets Operator

### Reliability
- [ ] All 3 probe types configured (startup + liveness + readiness)
- [ ] Resource requests AND limits set on every container
- [ ] `minReplicas: 2+` for any production workload
- [ ] PodDisruptionBudget defined for stateful or critical services
- [ ] `RollingUpdate` strategy with `maxUnavailable: 0`
- [ ] HPA configured for variable-load services

### Observability
- [ ] App exposes `/health` (liveness) and `/ready` (readiness) endpoints
- [ ] Structured JSON logging (no PII in logs)
- [ ] Resource labels: `app`, `version`, `environment`

---

## Related Skills

- `infra-devops:docker-patterns` — Multi-stage Dockerfiles and image security
- `infra-devops:deployment-patterns` — CI/CD pipelines, rollback strategy, health check endpoints
- (if the security plugin is installed) `security:security-review` — Broader security hardening context
- (if the build plugin is installed) `build:git-workflow` — Branching, commit and PR workflow for the manifests repo
