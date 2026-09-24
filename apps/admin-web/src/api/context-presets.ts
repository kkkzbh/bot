import {
  contextPresetCatalogResponseSchema,
  contextPresetCreateRequestSchema,
  contextPresetDefaultRequestSchema,
  contextPresetDefaultResponseSchema,
  contextPresetDetailResponseSchema,
  contextPresetUpdateRequestSchema,
  emptyResponseSchema,
  presetRevisionRequestSchema,
  rolePresetCreateRequestSchema,
  rolePresetDetailResponseSchema,
  rolePresetUpdateRequestSchema,
  type ContextPresetCatalogResponse,
  type ContextPresetDefinitionV1,
  type ContextPresetDetailResponse,
  type RolePresetDefinitionV1,
  type RolePresetDetailResponse,
} from '@contracts';
import { api, jsonBody } from '@/api/client';

export type {
  ContextPresetCatalogResponse,
  ContextPresetDefinitionV1,
  ContextPresetDetailResponse,
  RolePresetDefinitionV1,
  RolePresetDetailResponse,
};
export type RolePresetMessage = RolePresetDefinitionV1['messages'][number];

function expectedRevisionQuery(expectedRevision: string): string {
  const input = presetRevisionRequestSchema.parse({ expectedRevision });
  return `?expectedRevision=${encodeURIComponent(input.expectedRevision)}`;
}

export async function listContextPresets(): Promise<ContextPresetCatalogResponse> {
  return api('/context-presets', contextPresetCatalogResponseSchema);
}

export async function getContextPreset(id: string): Promise<ContextPresetDetailResponse> {
  return api(`/context-presets/${encodeURIComponent(id)}`, contextPresetDetailResponseSchema);
}

export async function createContextPreset(
  contextPreset: ContextPresetDefinitionV1,
): Promise<ContextPresetDetailResponse> {
  return api('/context-presets', contextPresetDetailResponseSchema, {
    method: 'POST',
    body: jsonBody(contextPresetCreateRequestSchema, { contextPreset }),
  });
}

export async function updateContextPreset(
  id: string,
  contextPreset: ContextPresetDefinitionV1,
  expectedRevision: string,
): Promise<ContextPresetDetailResponse> {
  return api(`/context-presets/${encodeURIComponent(id)}`, contextPresetDetailResponseSchema, {
    method: 'PUT',
    body: jsonBody(contextPresetUpdateRequestSchema, { contextPreset, expectedRevision }),
  });
}

export async function deleteContextPreset(id: string, expectedRevision: string): Promise<void> {
  await api(
    `/context-presets/${encodeURIComponent(id)}${expectedRevisionQuery(expectedRevision)}`,
    emptyResponseSchema,
    { method: 'DELETE' },
  );
}

export async function deleteContextPresetOverride(
  id: string,
  expectedRevision: string,
): Promise<ContextPresetDetailResponse> {
  return api(
    `/context-presets/${encodeURIComponent(id)}/override${expectedRevisionQuery(expectedRevision)}`,
    contextPresetDetailResponseSchema,
    { method: 'DELETE' },
  );
}

export async function setDefaultContextPreset(
  id: string,
): Promise<{ globalDefaultContextPresetId: string }> {
  return api('/context-presets/default', contextPresetDefaultResponseSchema, {
    method: 'PUT',
    body: jsonBody(contextPresetDefaultRequestSchema, { id }),
  });
}

export async function getRolePreset(id: string): Promise<RolePresetDetailResponse> {
  return api(`/role-presets/${encodeURIComponent(id)}`, rolePresetDetailResponseSchema);
}

export async function createRolePreset(
  rolePreset: RolePresetDefinitionV1,
): Promise<RolePresetDetailResponse> {
  return api('/role-presets', rolePresetDetailResponseSchema, {
    method: 'POST',
    body: jsonBody(rolePresetCreateRequestSchema, { rolePreset }),
  });
}

export async function updateRolePreset(
  id: string,
  rolePreset: RolePresetDefinitionV1,
  expectedRevision: string,
): Promise<RolePresetDetailResponse> {
  return api(`/role-presets/${encodeURIComponent(id)}`, rolePresetDetailResponseSchema, {
    method: 'PUT',
    body: jsonBody(rolePresetUpdateRequestSchema, { rolePreset, expectedRevision }),
  });
}

export async function deleteRolePreset(id: string, expectedRevision: string): Promise<void> {
  await api(
    `/role-presets/${encodeURIComponent(id)}${expectedRevisionQuery(expectedRevision)}`,
    emptyResponseSchema,
    { method: 'DELETE' },
  );
}

export async function deleteRolePresetOverride(
  id: string,
  expectedRevision: string,
): Promise<RolePresetDetailResponse> {
  return api(
    `/role-presets/${encodeURIComponent(id)}/override${expectedRevisionQuery(expectedRevision)}`,
    rolePresetDetailResponseSchema,
    { method: 'DELETE' },
  );
}
