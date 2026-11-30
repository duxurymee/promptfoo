---
sidebar_position: 50
title: Self-hosting
description: Self-host a Promptfoo server with Docker, Docker Compose, or Helm. Configure persistent storage, share eval results, and troubleshoot common deployment issues.
keywords:
  - AI testing
  - configuration
  - Docker
  - Docker Compose
  - Helm
  - Kubernetes
  - LLM eval
  - LLM evaluation
  - promptfoo
  - self-hosting
  - setup guide
  - team collaboration
---

# Self-hosting Promptfoo

Use the Promptfoo Docker image to host a server that stores and shares eval results.

Self-hosting enables you to:

- Share evals to a private instance
- Run evals in your CI/CD pipeline and aggregate results
- Keep sensitive data off your local machine

:::caution Enterprise Customers
If you are an enterprise customer, please do not install this version. Contact us instead for credentials for the enterprise image.
:::

The self-hosted app is an Express server serving the web UI and API.

:::warning
**Self-hosting is not recommended for production use cases.**

- Uses a local SQLite database that requires manual persistence management and cannot be shared across replicas
- Built for individual or experimental usage
- No multi-team support or role-based access control.
- No support for horizontal scalability. Evaluation jobs live in each server's memory and multiple pods cannot share the SQLite database, so running more than one replica (for example in Kubernetes) will lead to "Job not found" errors.
- Provides one local owner account, but no SSO, MFA, multi-user accounts, or role-based access control.

For production deployments requiring horizontal scaling, shared databases, or multi-team support, see our [Enterprise platform](/docs/enterprise/).
:::

## Method 1: Using Pre-built Docker Images (Recommended Start)

Get started quickly using a pre-built image.

### 1. Pull the Image

Pull the latest image or pin to a specific version (e.g., `0.109.1`):

```bash
# Pull latest
docker pull ghcr.io/promptfoo/promptfoo:latest

# Or pull a specific version
# docker pull ghcr.io/promptfoo/promptfoo:0.109.1

# You can verify image authenticity with:
# gh attestation verify oci://ghcr.io/promptfoo/promptfoo:latest --owner promptfoo
```

### 2. Run the Container

Create a strong bootstrap password in a file that the container's `promptfoo` user can read. Keep this file outside the data directory:

```bash
umask 077
openssl rand -base64 32 | tr -d '\n' > ./promptfoo-auth-password
```

Run the container with the password file mounted read-only and a persistent data directory:

```bash
docker run -d \
  --name promptfoo_container \
  --network host \
  -v /path/to/local_promptfoo:/home/promptfoo/.promptfoo \
  --mount type=bind,src="$PWD/promptfoo-auth-password",dst=/run/secrets/promptfoo-auth-password,readonly \
  -e PROMPTFOO_AUTH_REQUIRED=true \
  -e PROMPTFOO_AUTH_INITIAL_USERNAME=owner \
  -e PROMPTFOO_AUTH_INITIAL_PASSWORD_FILE=/run/secrets/promptfoo-auth-password \
  -e OPENAI_API_KEY=sk-abc123 \
  ghcr.io/promptfoo/promptfoo:latest
```

The password must be at least 16 characters. On Linux, set the mounted file's owner and permissions so only the container process can read it. `PROMPTFOO_AUTH_INITIAL_PASSWORD` is also supported for secret-manager environments, but the password-file option is preferred. The owner is created once in the persistent database; changing the bootstrap secret later does not change the stored password.

The `--network host` example is for local testing on Linux: it lets the server see local browser connections as loopback. Docker Desktop does not provide the same host-network behavior by default. For Docker Desktop or a bridged deployment, put an HTTPS reverse proxy in front of the container, have it set `X-Forwarded-Proto: https`, and set `PROMPTFOO_TRUSTED_PROXY` to the proxy's exact IP address or CIDR.

:::info
`~/.promptfoo/` is the default data directory.
:::

**Key Parameters:**

- **`-d`**: Run in detached mode (background).
- **`--name promptfoo_container`**: Assign a name to the container.
- **`--network host`**: Use the host network for local-only HTTP testing on Linux. For bridged networking or remote access, use HTTPS through a trusted reverse proxy.
- **`-v /path/to/local_promptfoo:/home/promptfoo/.promptfoo`**: Maps the container's data directory (`/home/promptfoo/.promptfoo`, containing `promptfoo.db`) to your local filesystem. Replace `/path/to/local_promptfoo` with your preferred host path (e.g., `./promptfoo_data`). **Data will be lost if this volume mapping is omitted.**
- **`-e OPENAI_API_KEY=sk-abc123`**: Example of setting an environment variable. Add necessary API keys here so users can run evals directly from the web UI. Replace `sk-abc123` with your actual key.

With the Linux host-network example, access the UI at `http://localhost:3000` and sign in with the bootstrap username and password. With Docker's default bridge network, a published port reaches the container through the Docker gateway, so `http://localhost:3000` is not loopback from the server's point of view and login is rejected. Use HTTPS through a reverse proxy for bridged deployments and remote access; set `PROMPTFOO_TRUSTED_PROXY` to that proxy's exact IP address or CIDR so the server can recognize forwarded HTTPS safely.

## Method 2: Using Docker Compose

For managing multi-container setups or defining configurations declaratively, use Docker Compose.

### 1. Create `docker-compose.yml`

Create a `docker-compose.yml` file in your project directory. Reuse the password file created in Method 1 and make sure the container user can read it:

```yaml title="docker-compose.yml"
version: '3.8'

services:
  promptfoo_container: # Consistent service and container name
    image: ghcr.io/promptfoo/promptfoo:latest # Or pin to a specific version tag
    network_mode: host # Linux local-only HTTP testing; use an HTTPS proxy on Docker Desktop
    volumes:
      # Map host directory to container data directory for persistence
      # Create ./promptfoo_data on your host first!
      - ./promptfoo_data:/home/promptfoo/.promptfoo
      # Keep the bootstrap password outside the persistent app data volume.
      - ./promptfoo-auth-password:/run/secrets/promptfoo-auth-password:ro
    environment:
      - PROMPTFOO_AUTH_REQUIRED=true
      - PROMPTFOO_AUTH_INITIAL_USERNAME=owner
      - PROMPTFOO_AUTH_INITIAL_PASSWORD_FILE=/run/secrets/promptfoo-auth-password
      # Set this to the exact reverse proxy IP/CIDR when HTTPS terminates before the app.
      # - PROMPTFOO_TRUSTED_PROXY=10.0.0.10
      # Optional: Adjust chunk size for large evals (See Troubleshooting)
      - PROMPTFOO_SHARE_CHUNK_SIZE=10
      # Add other necessary environment variables (e.g., API keys)
      - OPENAI_API_KEY=your_key_here
      # Example: Google API Key
      # - GOOGLE_API_KEY=your_google_key_here
# Optional: Define a named volume managed by Docker (alternative to host path mapping)
# volumes:
#   promptfoo_data:
#     driver: local
# If using a named volume, change the service volume mapping to:
#     volumes:
#       - promptfoo_data:/home/promptfoo/.promptfoo
```

:::info Using Host Paths vs. Named Volumes
The example above uses a host path mapping (`./promptfoo_data:/home/promptfoo/.promptfoo`) which clearly maps to a directory you create. Alternatively, you can use Docker named volumes (uncomment the `volumes:` section and adjust the service `volumes:`).
:::

`network_mode: host` is for local testing on Linux. Docker Desktop users should use bridge networking and place an HTTPS reverse proxy in front of the app, with the proxy's address configured in `PROMPTFOO_TRUSTED_PROXY`.

### 2. Create Host Directory (if using host path)

If you used `./promptfoo_data` in the `volumes` mapping, create it:

```bash
mkdir -p ./promptfoo_data
```

### 3. Run with Docker Compose

Start the container in detached mode:

```bash
docker compose up -d
```

Stop the container (data remains in `./promptfoo_data` or the named volume):

```bash
docker compose stop
```

Stop and remove the container (data remains):

```bash
docker compose down
```

## Method 3: Using Kubernetes with Helm

:::warning
Helm support is currently experimental. Please report any issues you encounter.
:::

Deploy promptfoo to Kubernetes using the provided Helm chart located within the main promptfoo repository.

:::info
Keep `replicaCount: 1` (the default) as the self-hosted server uses a local SQLite database and in-memory job queue that cannot be shared across multiple replicas.
:::

### Prerequisites

- A Kubernetes cluster (e.g., Minikube, K3s, GKE, EKS, AKS)
- Helm v3 installed (`brew install helm` or see [Helm docs](https://helm.sh/docs/intro/install/))
- `kubectl` configured to connect to your cluster
- Git installed

### Installation

1. **Clone the promptfoo Repository:**
   If you haven't already, clone the main promptfoo repository:

   ```bash
   git clone https://github.com/promptfoo/promptfoo.git
   cd promptfoo
   ```

2. **Create the bootstrap Secret:**

   Create a strong password file with at least 16 characters, then store it in a Kubernetes Secret:

   ```bash
   umask 077
   openssl rand -base64 32 | tr -d '\n' > ./promptfoo-auth-password
   kubectl create secret generic promptfoo-auth \
     --from-literal=username=owner \
     --from-file=password=./promptfoo-auth-password
   ```

   The chart's default configuration requires local authentication and refuses to render until `auth.bootstrapSecret.name` references an existing Secret. It reads username and password through `secretKeyRef`; credentials do not belong in Helm values or command-line `--set` arguments.

### Configuration

The Helm chart uses PersistentVolumeClaims (PVCs) for data persistence. By default, it creates a PVC named `promptfoo` requesting 1Gi of storage using the default StorageClass.

Customize the installation using a `values.yaml` file or `--set` flags. The default Secret name is `promptfoo-auth`; set `auth.bootstrapSecret.name` if you choose another name.

**Example (`my-values.yaml`):**

```yaml title="my-values.yaml"
image:
  tag: v0.54.0 # Pin to a specific version

auth:
  required: true
  disable: false
  bootstrapSecret:
    name: promptfoo-auth
    usernameKey: username
    passwordKey: password
  # Exact TLS-terminating proxy IP/CIDR; omit when the app itself serves HTTPS.
  trustedProxy: ''

persistentVolumeClaims:
  - name: promptfoo
    size: 10Gi # Increase storage size
    # Optional: Specify a StorageClass if the default is not suitable
    # storageClassName: my-ssd-storage

service:
  type: LoadBalancer # Expose via LoadBalancer (adjust based on your cluster/needs)

# Optional: Configure ingress if you have an ingress controller
# ingress:
#   enabled: true
#   className: "nginx" # Or your ingress controller class
#   hosts:
#     - host: promptfoo.example.com
#       paths:
#         - path: /
#           pathType: ImplementationSpecific
#   tls: []
#   #  - secretName: promptfoo-tls
#   #    hosts:
#   #      - promptfoo.example.com
```

Install with custom values:

```bash
# Ensure you are in the root of the cloned promptfoo repository
helm install my-promptfoo ./helm/chart/promptfoo -f my-values.yaml
```

For remote access, expose the service through HTTPS. If TLS terminates at an ingress or reverse proxy, set `auth.trustedProxy` to that proxy's exact IP address or CIDR so forwarded HTTPS headers are trusted only from that proxy.

Or use `--set` for quick changes:

```bash
# Ensure you are in the root of the cloned promptfoo repository. Authentication
# still requires auth.bootstrapSecret.name in a values file.
helm install my-promptfoo ./helm/chart/promptfoo \
  --set image.tag=0.109.1 \
  --set service.type=NodePort
```

Refer to the [chart's `values.yaml`](https://github.com/promptfoo/promptfoo/blob/main/helm/chart/promptfoo/values.yaml) for all available options.

### Persistence Considerations

Ensure your Kubernetes cluster has a default StorageClass configured, or explicitly specify a `storageClassName` in your values that supports `ReadWriteOnce` access mode for the PVC.

The initial owner and active sessions are stored in this persistent database. Keep the PVC mounted across restarts. Rotating the Kubernetes Secret after the first initialization does not change the owner password; use `promptfoo auth local reset-password` on the host/container with access to the same database to recover the account. Set `auth.disable: true` only as an explicit break-glass option.

## Alternative: Building from Source

If you want to build the image yourself:

### 1. Clone the Repository

```sh
git clone https://github.com/promptfoo/promptfoo.git
cd promptfoo
```

### 2. Build the Docker Image

```sh
# Build for your current architecture
docker build -t promptfoo:custom .

# Or build for a specific platform like linux/amd64
# docker build --platform linux/amd64 -t promptfoo:custom .
```

Images built from this Dockerfile are marked as custom containers. To apply a Promptfoo update,
first advance the checkout to the desired release, then rebuild and redeploy. Choose a base image with a
[supported Node.js version](/docs/installation#nodejs-runtime-support). Use `docker build --pull` when a
tagged parent image must be refreshed. An unchanged build context produces the same Promptfoo
version.

To refresh Alpine packages even when the parent image is unchanged, change the
`OS_PACKAGE_REFRESH` build argument on each rebuild:

```sh
docker build --pull --build-arg OS_PACKAGE_REFRESH="$(date +%s)" -t promptfoo:custom .
```

Custom Dockerfiles that bake Promptfoo into another base image should identify themselves so update
notices do not suggest a host-level `npm` or `npx` command:

```dockerfile
ENV PROMPTFOO_RUNNING_IN_DOCKER=1
ENV PROMPTFOO_OFFICIAL_DOCKER_IMAGE=0
```

If your Dockerfile derives from the official Promptfoo image, reset the upstream-image marker while
keeping container detection enabled. This prevents update notices from suggesting that users replace
your customized image with the upstream image:

```dockerfile
FROM ghcr.io/promptfoo/promptfoo:latest
ENV PROMPTFOO_OFFICIAL_DOCKER_IMAGE=0
```

Existing derived images that inherit the marker receive safe fallback guidance to refresh the
Promptfoo base, rebuild the customized image, and then redeploy it.

### 3. Run the Custom Docker Container

Use the same `docker run` command as in Method 1, but replace the image name:

```bash
docker run -d \
  --name promptfoo_custom_container \
  -p 3000:3000 \
  -v /path/to/local_promptfoo:/home/promptfoo/.promptfoo \
  promptfoo:custom
```

Remember to include the volume mount (`-v`) for data persistence.

## Configuring the CLI

For an auth-enabled instance, sign in to the CLI against the same owner account used by the Web UI:

```sh
promptfoo auth local login --host https://promptfoo.example.com
promptfoo auth local whoami
promptfoo auth local logout
```

The password prompt masks input. The CLI stores only its opaque session token, host, and username in the global Promptfoo config with owner-only file permissions. Logging out removes the token but keeps the instance marked as requiring authentication. Run `promptfoo auth local reset-password` on the server host or container with access to the same database to reset the owner password; this revokes all existing sessions. Keep using `promptfoo auth login` for the separate Promptfoo Cloud API-key account.

The local CLI session checks access before protected CLI commands run. Evaluations still execute on the machine running the CLI. The CLI token does not create a Web UI cookie or authorize business API calls.

For an auth-disabled instance, configure the `promptfoo` CLI to communicate with it instead of the default cloud service. This is necessary for commands like `promptfoo share`. The sharing instructions below apply only when local authentication is disabled; auth-required deployments protect business API calls with the Web session, so use the authenticated Web UI for server-side operations.

Set these environment variables before running `promptfoo` commands:

```sh
export PROMPTFOO_REMOTE_API_BASE_URL=http://your-server-address:3000
export PROMPTFOO_REMOTE_APP_BASE_URL=http://your-server-address:3000
```

Replace `http://your-server-address:3000` with the actual URL of your self-hosted instance (e.g., `http://localhost:3000` if running locally).

After configuring the CLI, you need to explicitly upload eval results to your self-hosted instance:

1. Run `promptfoo eval` to execute your eval
2. Run `promptfoo share` to upload the results
3. Or use `promptfoo eval --share` to do both in one command

Alternatively, configure these URLs permanently in your `promptfooconfig.yaml`:

```yaml title="promptfooconfig.yaml"
# Configure sharing to your self-hosted instance
sharing:
  apiBaseUrl: http://your-server-address:3000
  appBaseUrl: http://your-server-address:3000

prompts:
  - 'Tell me about {{topic}}'

providers:
  - openai:o4-mini
# ... rest of config ...
```

### Configuration Priority

promptfoo resolves the sharing target URL in this order (highest priority first):

1. Config file (`sharing.apiBaseUrl` and `sharing.appBaseUrl`)
2. Environment variables (`PROMPTFOO_REMOTE_API_BASE_URL`, `PROMPTFOO_REMOTE_APP_BASE_URL`)
3. Cloud configuration (set via `promptfoo auth login`)
4. Default promptfoo cloud URLs

### Expected URL Format

When configured correctly, your self-hosted server handles requests like:

- **API Endpoint**: `http://your-server:3000/api/eval`
- **Web UI Link**: `http://your-server:3000/eval/{evalId}`

## Advanced Configuration

### Eval Storage Path

By default, promptfoo stores its SQLite database (`promptfoo.db`) in `/home/promptfoo/.promptfoo` _inside the container_. Ensure this directory is mapped to persistent storage using volumes (as shown in the Docker and Docker Compose examples) to save your evals across container restarts.

By default, promptfoo externalizes large binary outputs (for example, images/audio) to the local filesystem under `/home/promptfoo/.promptfoo/blobs` and replaces inline base64 with lightweight references. To keep media inline (legacy behavior), set `PROMPTFOO_INLINE_MEDIA=true`. Make sure your volume mapping includes `/home/promptfoo/.promptfoo/blobs` so media persists across restarts.

`PROMPTFOO_MEDIA_PATH` applies only to legacy `storageRef` media, which defaults to `/home/promptfoo/.promptfoo/media`; it does not move the `blobs` directory. Set it before media storage is first used: that location stays fixed for the process.

### Custom Config Directory

You can override the default internal configuration directory (`/home/promptfoo/.promptfoo`) using the `PROMPTFOO_CONFIG_DIR` environment variable. If set, promptfoo uses this path _inside the container_ for both configuration files and the `promptfoo.db` database. You still need to map this custom path to a persistent volume.

**Example:** Store data in `/app/data` inside the container, mapped to `./my_custom_data` on the host.

```bash
# Create host directory
mkdir -p ./my_custom_data

# Run container
docker run -d --name promptfoo_container -p 3000:3000 \
  -v ./my_custom_data:/app/data \
  -e PROMPTFOO_CONFIG_DIR=/app/data \
  ghcr.io/promptfoo/promptfoo:latest
```

### Provider Customization

Customize which LLM providers appear in the eval creator UI for cost control, compliance, or routing through internal gateways.

Place a `ui-providers.yaml` file in your `.promptfoo` directory (same location as `promptfoo.db`). When this file exists, only listed providers appear in the UI.

**Example configuration:**

```yaml title="ui-providers.yaml"
providers:
  # Simple provider IDs
  - openai:gpt-5.4-mini
  - anthropic:messages:claude-sonnet-5

  # With labels and defaults
  - id: openai:gpt-5.1
    label: GPT-5.1 (Company Approved)
    config:
      temperature: 0.7
      max_tokens: 4096

  # Custom HTTP provider with env var credentials
  - id: 'http://llm-gateway.company.com/v1'
    label: Internal Gateway
    config:
      method: POST
      headers:
        Authorization: 'Bearer {{ env.INTERNAL_API_KEY }}'
```

**Docker deployment:**

```bash
docker run -d \
  --name promptfoo_container \
  -p 3000:3000 \
  -v ./promptfoo_data:/home/promptfoo/.promptfoo \
  -e INTERNAL_API_KEY=your-key \
  ghcr.io/promptfoo/promptfoo:latest

# Place ui-providers.yaml in ./promptfoo_data/
cp ui-providers.yaml ./promptfoo_data/
```

**Kubernetes ConfigMap:**

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: promptfoo-providers
data:
  ui-providers.yaml: |
    providers:
      - openai:gpt-5.1
      - anthropic:messages:claude-sonnet-5
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: promptfoo
spec:
  template:
    spec:
      containers:
        - name: promptfoo
          image: ghcr.io/promptfoo/promptfoo:latest
          volumeMounts:
            - name: config
              mountPath: /home/promptfoo/.promptfoo/ui-providers.yaml
              subPath: ui-providers.yaml
      volumes:
        - name: config
          configMap:
            name: promptfoo-providers
```

:::info Behavior Changes

When `ui-providers.yaml` exists:

- Only configured providers shown (replaces default ~600 providers)
- "Reference Local Provider" button hidden in eval creator
- Configuration is cached - restart required after changes: `docker restart promptfoo_container`

:::

:::caution Security - Credentials

**DO NOT store API keys in ui-providers.yaml**. Use environment variables with Nunjucks syntax:

```yaml
# ui-providers.yaml
providers:
  - id: 'http://internal-api.com/v1'
    config:
      headers:
        Authorization: 'Bearer {{ env.INTERNAL_API_KEY }}'
```

```bash
# Pass via environment
docker run -e INTERNAL_API_KEY=your-key ...
```

For Kubernetes, use Secrets (not ConfigMaps) for sensitive data.

:::

**Configuration fields:**

```yaml
providers:
  - id: string # Required - Provider identifier
    label: string # Optional - Display name
    config: # Optional - Default settings
      temperature: number # 0.0-2.0
      max_tokens: number
      # HTTP providers
      method: string # POST, GET, etc.
      headers: object # Custom headers
      # Cloud providers
      region: string # AWS region, etc.
```

**Provider ID formats:**

- **OpenAI:** `openai:gpt-5.1`, `openai:gpt-5.4-mini`
- **Anthropic:** `anthropic:messages:claude-sonnet-5`
- **AWS Bedrock:** `bedrock:us.anthropic.claude-sonnet-5`
- **Azure OpenAI:** `azureopenai:chat:deployment-name`
- **Custom HTTP:** `http://your-api.com/v1` or `https://...`

See [Provider Documentation](/docs/providers/) for complete list.

**Troubleshooting:**

**Providers not updating:** Restart required after config changes.

```bash
docker restart promptfoo_container
# or: docker compose restart
# or: kubectl rollout restart deployment/promptfoo
```

**Providers missing:** Check logs for validation errors:

```bash
docker logs promptfoo_container | grep "Invalid provider"
```

Common issues: missing `id` field, invalid provider ID format, YAML syntax errors.

**Config not detected:** Verify file location and permissions:

```bash
docker exec promptfoo_container ls -la /home/promptfoo/.promptfoo/
docker exec promptfoo_container cat /home/promptfoo/.promptfoo/ui-providers.yaml
```

File must be named `ui-providers.yaml` or `ui-providers.yml` (case-sensitive on Linux).

## Deploying Behind a Reverse Proxy with Base Path

To serve promptfoo at a URL prefix (e.g., `https://example.com/promptfoo/`), rebuild the Docker image with `VITE_PUBLIC_BASENAME` and configure your reverse proxy to strip the prefix.

### Build the Image

```bash
docker build --build-arg VITE_PUBLIC_BASENAME=/promptfoo -t my-promptfoo .
```

### Nginx Configuration

For an auth-enabled instance, set `PROMPTFOO_TRUSTED_PROXY` on the app to the exact address or CIDR used by Nginx. Preserve the original host and forward the HTTPS scheme:

```nginx
location /promptfoo/ {
    proxy_pass http://localhost:3000/;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

### Traefik Configuration

```yaml
http:
  routers:
    promptfoo:
      rule: 'PathPrefix(`/promptfoo`)'
      middlewares:
        - strip-promptfoo
      service: promptfoo
  middlewares:
    strip-promptfoo:
      stripPrefix:
        prefixes:
          - '/promptfoo'
  services:
    promptfoo:
      loadBalancer:
        servers:
          - url: 'http://promptfoo:3000'
```

The `VITE_PUBLIC_BASENAME` build argument configures the frontend to use the correct paths for routing, API calls, and WebSocket connections.

## Specifications

### Client Requirements (Running `promptfoo` CLI)

- **OS**: Linux, macOS, Windows
- **CPU**: 2+ cores, 2.0GHz+ recommended
- **GPU**: Not required
- **RAM**: 4 GB+
- **Storage**: 10 GB+
- Install npm and a [supported Node.js version](/docs/installation#nodejs-runtime-support).

### Server Requirements (Hosting the Web UI/API)

The server component is optional; you can run evals locally or in CI/CD without it.

**Host Machine:**

- **OS**: Any OS capable of running Docker/Kubernetes
- **CPU**: 4+ cores recommended
- **RAM**: 8GB+ (16GB recommended for heavy use)
- **Storage**: 100GB+ recommended for container volumes and database (SSD recommended for database volume)

## Troubleshooting

### Lost Data After Container Restart

**Problem**: Evals disappear after `docker compose down` or container restarts.

**Solution**: This indicates missing or incorrect volume mapping. Ensure your `docker run` command or `docker-compose.yml` correctly maps a host directory or named volume to `/home/promptfoo/.promptfoo` (or your `PROMPTFOO_CONFIG_DIR` if set) inside the container. Review the `volumes:` section in the examples above.

### Results Not Appearing in Self-Hosted UI

**Problem**: Running `promptfoo eval` stores results locally instead of showing them in the self-hosted UI.

**Solution**:

1. By default, `promptfoo eval` stores results locally (run `promptfoo view` to view them)
2. To upload results to your self-hosted instance, run `promptfoo share` after eval
3. Configure your self-hosted instance using ONE of these methods:

   **Option A: Environment Variables (temporary)**

   ```bash
   export PROMPTFOO_REMOTE_API_BASE_URL=http://your-server:3000
   export PROMPTFOO_REMOTE_APP_BASE_URL=http://your-server:3000
   ```

   **Option B: Config File (permanent - recommended)**

   ```yaml title="promptfooconfig.yaml"
   sharing:
     apiBaseUrl: http://your-server:3000
     appBaseUrl: http://your-server:3000
   ```

   Replace `your-server` with your actual server address (e.g., `192.168.1.100`, `promptfoo.internal.company.com`, etc.)

4. Then run: `promptfoo eval` followed by `promptfoo share`

:::tip What to Expect
After running `promptfoo share`, you should see output like:

```
View results: http://192.168.1.100:3000/eval/abc-123-def
```

This URL points to your self-hosted instance, not the local viewer.
:::

## See Also

- [Configuration Reference](../configuration/reference.md)
- [Command Line Interface](./command-line.md)
- [Sharing Results](./sharing.md)
