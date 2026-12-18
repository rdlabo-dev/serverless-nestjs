"""Tool fields shared by the MCP server and the offline Playground."""


def tool_fields(agent, key):
    spec = agent._tools[key]
    output = spec.get("outputSchema")
    if output and getattr(agent._handlers[key], "__agent_read__", (None, False))[1]:
        output = {
            "anyOf": [
                *output.get("anyOf", [output]),
                {
                    "type": "object",
                    "required": ["text", "nextCursor", "restarted"],
                    "properties": {
                        "text": {"type": "string"},
                        "nextCursor": {"type": ["string", "null"]},
                        "restarted": {"type": "boolean"},
                    },
                    "additionalProperties": False,
                },
            ]
        }
    return dict(name=key, description=spec["description"], inputSchema=spec["parameters"], outputSchema=output)
