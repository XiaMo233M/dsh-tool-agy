# Running `agy` inside a VM (optional)

A deployment option for people who want the **host to stay completely proxy-free**.
`agy` runs in a VM that owns a TUN; the host only exchanges tasks and text with it.

This is not part of the plugin. The plugin still spawns a local `command`; with this
setup you stop using the plugin's tool and call the CLI wrapper instead.

## Shape

```
host (no proxy, no agy)                 VM (TUN owns egress)
┌──────────────────────────┐          ┌──────────────────────────┐
│  DSH / editor            │          │  mihomo TUN → residential│
│  agy-vm.cmd ─────────────┼─ task ──▶│  agent.js                │
│  server.js :18899        │          │    └─ agy --print ...    │
│        ▲                 │◀ result ─│       (reads host drives)│
└────────┼─────────────────┘          └──────────────────────────┘
         └──────── VM long-polls the host ────────┘
```

## Why the channel runs backwards

Measured on VMware Workstation:

| Direction | Result |
| --- | --- |
| host → VM | **blocked** (host-side `VMnet1`/`VMnet8` show as `Not Present`) |
| VM → host | **works** (NAT allows outbound) |

So the VM is the client: it long-polls the host for tasks and posts results back.
The host opens **no inbound port into the VM**, and nothing needs fixing in the
VMware virtual network. Adding a port forward to `vmnetnat.conf` was tried and made
`VMware NAT Service` fail to start — do not do it.

## Files

| File | Runs on | Role |
| --- | --- | --- |
| `host/server.js` | host | task queue + result sink, listens on `:18899` |
| `host/agy-vm.cmd` / `.ps1` | host | submit a task, print the answer |
| `host/agy-usage.cmd` / `.ps1` | host | query quota through the VM |
| `vm/agent.js` | VM | poll, run `agy --print`, post the result |
| `vm/boot.ps1` | VM | boot: map drives → TUN → egress gate → start agent |

## Setup

1. Host: put `host/*` somewhere, run `agy-vm.cmd` once — it creates `token.txt` and starts `server.js`.
2. Allow the single inbound port:
   ```powershell
   netsh advfirewall firewall add rule name="agy-bridge" dir=in action=allow protocol=TCP localport=18899
   ```
3. VM: put `vm/agent.js` at `C:\dsh\agy-bridge\agent.js`, copy `token.txt` there, and set `HOST`/`PORT`
   at the top of `agent.js` to the host's LAN address.
4. VM: install `vm/boot.ps1` as `C:\dsh\boot.ps1` and start it from the Startup folder.
   **Save it as UTF-8 with BOM and CRLF** — see pitfalls.
5. In the VM, log in once by running `agy` interactively.

Use:

```bat
agy-vm.cmd -Task "where does this state machine break" -Model hydrogen -Effort high -Cwd E:\code\demo
agy-usage.cmd
```

## Egress gate

`boot.ps1` does not treat "the mihomo process exists" as "the proxy works". It checks the
exit IP against `C:\dsh\expect-ip.txt`:

Measured cold boot:

```
23:53:12  mihomo up = True          process is up
23:53:15  egress = 101.228.88.183   still the real direct IP
23:53:26  egress = 198.88.215.125   TUN has taken over
```

That is a ~14 s window where trusting the process would leak real traffic. The gate
retries twice, restarts the TUN once, and if it still fails it **refuses to start the
agent** and writes `C:\dsh\GATE-FAILED.txt`.

## Measured

| Item | Value |
| --- | --- |
| `agy --version` round trip through the bridge | 230–770 ms |
| bridge overhead on top of a real call | negligible (agy itself takes 9–15 s) |
| VM disk after removing DSH from it | gave back ~4.9 GB |

## Pitfalls

1. **PowerShell scripts must be UTF-8 with BOM + CRLF.** A CJK-containing `.ps1` saved without
   BOM is read as GBK by PowerShell 5.1 and throws "string missing terminator" — the boot
   script then silently never runs.
2. **Audit junctions before deleting a tree.** In the VM, a junction pointing at a host drive
   turns a recursive delete into host data loss. Enumerate reparse points first and confirm
   every target is inside the tree.
3. **`fs.realpath` on a mapped drive returns UNC** (`\\vmware-host\Shared Folders\...`).
   Anything that compares path strings for identity (DSH workspace grouping does) breaks
   inside the VM until both sides are the same form.
4. **`vmrun runProgramInGuest` runs in session 0** by default and cannot see user-session
   drive mappings; pass `-interactive` when you need them.
