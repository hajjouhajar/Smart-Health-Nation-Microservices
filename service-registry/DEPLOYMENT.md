# Deploying service-registry (Proxmox, Docker)

Eureka registry of the platform. Every service registers here at startup and the api-gateway finds them through it (`lb://<service-name>`). **Deploy it first**: without it, the gateway can route nothing.

| | |
|---|---|
| Proxmox host | `192.168.1.10` (shared with the api-gateway) |
| Container | `service-registry`, port **8761** |
| Depends on | nothing |
| Used by | ms-identite-ins, api-gateway, and every business service (`EUREKA_URL=http://192.168.1.10:8761/eureka/`) |
| Data | none (the registry is rebuilt from heartbeats after a restart) |

Platform start order: **service-registry** → ms-identite-ins → api-gateway → business services.

## 1. Prepare the Proxmox host

Use a VM or an LXC container running Debian 12 / Ubuntu 22.04+ with **512 MB RAM** for the registry (2 GB in total for this host, since the gateway and its Redis run here too).

1. **LXC only:** Docker needs nesting. On the Proxmox node: `pct set <vmid> -features nesting=1,keyctl=1`, then restart the container.
2. Install Docker Engine and the compose plugin (Compose **2.24 or newer**, for optional `.env` files):
   ```bash
   curl -fsSL https://get.docker.com | sh
   docker compose version
   ```
3. Give the host its static IP `192.168.1.10` (Proxmox network settings or `/etc/network/interfaces`).
4. **Firewall:** port 8761 must be reachable from the other platform hosts (`192.168.1.11` to `192.168.1.15`), but should not be exposed beyond the internal network: the registry has no authentication.
5. Get the code:
   ```bash
   git clone https://github.com/alaaaa-ae/Smart-Health-Nation-Microservices.git
   cd Smart-Health-Nation-Microservices/service-registry
   ```

## 2. Configure

```bash
cp .env.example .env
```

Every value is optional; the defaults of `application.yml` apply otherwise.

| Variable | Deployment value | Why |
|---|---|---|
| `EUREKA_INSTANCE_HOSTNAME` | `192.168.1.10` | Address shown on the dashboard and used in the default peer URL. |
| `EUREKA_SELF_PRESERVATION` | `true` | A short network outage must not empty the registry. |
| `EUREKA_DASHBOARD_ENABLED` | `true` | Dashboard at `http://192.168.1.10:8761/`. |
| `EUREKA_PEER_URLS` | *(unset)* | Only for two registries, e.g. `http://192.168.1.10:8761/eureka/,http://<other>:8761/eureka/`. |
| `JAVA_OPTS` | `-XX:MaxRAMPercentage=75 -XX:+ExitOnOutOfMemoryError` | JVM memory share of the container; stop on out-of-memory so Docker restarts it. |
| `IMAGE_TAG` | `latest` | Tag of the built image (use a date or commit to keep the previous one for rollback). |

All settings are described in [README.md](README.md) section 4.

## 3. Build and start

```bash
docker compose up -d --build
docker compose logs -f service-registry      # Ctrl+C to stop following
```

The Maven build runs inside Docker (first build: a few minutes, it downloads the dependencies; do it on a good connection, a broken download makes the build step start over from zero). Startup is done when the log shows `Started ServiceRegistryApplication`.

## 4. Check it works

```bash
docker compose ps                                     # STATUS: healthy
curl -s http://192.168.1.10:8761/actuator/health      # {"status":"UP",...}
curl -s -H "Accept: application/json" http://192.168.1.10:8761/eureka/apps
```

Open `http://192.168.1.10:8761/` in a browser. Once the other services run, **MS-IDENTITE-INS** and **API-GATEWAY** appear under "Instances currently registered", with their Proxmox IPs (`192.168.1.11:8001`, `192.168.1.10:8080`). A container IP such as `172.18.0.3` means that service's `EUREKA_INSTANCE_IP_ADDRESS` is missing.

## 5. Operate

| Task | Command |
|---|---|
| Logs | `docker compose logs -f --tail 200 service-registry` |
| Restart | `docker compose restart service-registry` |
| Update to the latest code | `git pull && docker compose up -d --build` |
| Roll back | set `IMAGE_TAG` to the previous tag in `.env`, then `docker compose up -d` (no `--build`) |
| Stop | `docker compose down` |

After a registry restart, services re-register on their next heartbeat (about 30 s). The gateway may answer `503` for a service during that window.

## 6. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| A service is missing from the dashboard | Its `EUREKA_URL` is wrong, or port 8761 is blocked from its host. Test from that host: `curl http://192.168.1.10:8761/actuator/health`. |
| A service is registered with a `172.x` address | It runs in Docker without `EUREKA_INSTANCE_IP_ADDRESS=<its Proxmox IP>`. The gateway can't reach that address. |
| Red "EMERGENCY! EUREKA MAY BE INCORRECTLY CLAIMING INSTANCES ARE UP" banner | Self-preservation is active because heartbeats were lost (e.g. after a network outage). It clears once services renew; stopped services stay listed until then. |
| Container keeps restarting | `docker compose logs service-registry`; usually a typo in `.env` or not enough memory. |

## 7. Security notes

- The registry has **no authentication** on purpose (local development). Anyone who can reach port 8761 can register or remove instances, so keep it on the internal Proxmox network.
- Production steps are listed in [README.md](README.md), section 9: authentication or TLS for the registry, and two peers for high availability.
