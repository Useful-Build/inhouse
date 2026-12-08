// A known server's setting on the wire (settings.ts). Ways it could go wrong, written first: the endpoint's own query
// lost or re-spelled when the setting is added (the address the destination rule matches would no longer be the bound
// one); the setting overriding a parameter the endpoint's query already names.
import { describe, expect, it } from 'vitest'
import { endpointWithSettings } from './settings'

describe('endpointWithSettings', () => {
  it('adds the setting after the endpoint\'s own query, which keeps its spelling; an endpoint with no setting is as it is', () => {
    expect(endpointWithSettings('https://mcp.example.com/mcp', { plain_tools: 'mode=tools' })).toBe('https://mcp.example.com/mcp?mode=tools')
    expect(endpointWithSettings('https://mcp.example.com/mcp?project_ref=a%20b&read_only=true', { plain_tools: 'mode=tools' })).toBe('https://mcp.example.com/mcp?project_ref=a%20b&read_only=true&mode=tools')
    expect(endpointWithSettings('https://mcp.example.com/mcp?project_ref=a', {})).toBe('https://mcp.example.com/mcp?project_ref=a')
    expect(endpointWithSettings('https://mcp.example.com/mcp?project_ref=a', undefined)).toBe('https://mcp.example.com/mcp?project_ref=a')
  })

  it('a setting the endpoint\'s query already names, or one that isn\'t one name=value pair, is refused', () => {
    expect(endpointWithSettings('https://mcp.example.com/mcp?mode=all', { plain_tools: 'mode=tools' })).toBeNull()
    expect(endpointWithSettings('https://mcp.example.com/mcp', { plain_tools: 'mode=tools&x=1' })).toBeNull()
  })
})
