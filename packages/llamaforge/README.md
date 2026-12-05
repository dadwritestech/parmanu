# @parmanu/llamaforge

Slash commands for a LlamaForge router (or any llama-server router) on this machine:

- `/models`: what the router has, loaded models first (marked ●).
- `/load <id>`: loads a model.
- `/unload <id>`: frees its memory. The router keeps models side by side, so unload one before loading the next.

| Variable | Default |
| --- | --- |
| `LLAMAFORGE_URL` | `http://localhost:8080/v1` |
| `LLAMAFORGE_API_KEY` | read from `router_api_key` in the config below |
| `LLAMAFORGE_CONFIG` | `~/LlamaForge/config.json` |

The key is kept in memory and sent only as a Bearer header to the router. It is never printed or shown to the model.

```sh
anu install npm:@parmanu/llamaforge
```
