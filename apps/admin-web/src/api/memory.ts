import {
  emptyResponseSchema,
  memoryConsolidationResultSchema,
  memoryDeleteUserResponseSchema,
  memoryOverviewResponseSchema,
  memoryUserDetailResponseSchema,
  memoryUserListResponseSchema,
  type MemoryConsolidationResult,
  type MemoryDeleteUserResponse,
  type MemoryOverviewResponse,
  type MemoryUserDetailResponse,
  type MemoryUserListResponse,
} from '@contracts';
import { api } from '@/api/client';

export type { MemoryConsolidationResult, MemoryOverviewResponse, MemoryUserDetailResponse, MemoryUserListResponse };

export function getMemoryOverview(): Promise<MemoryOverviewResponse> {
  return api('/memory/overview', memoryOverviewResponseSchema);
}

export function listMemoryUsers(query = ''): Promise<MemoryUserListResponse> {
  return api(`/memory/users${query ? `?query=${encodeURIComponent(query)}` : ''}`, memoryUserListResponseSchema);
}

export function getMemoryUser(userKey: string): Promise<MemoryUserDetailResponse> {
  return api(`/memory/users/${encodeURIComponent(userKey)}`, memoryUserDetailResponseSchema);
}

export function deleteMemoryFact(id: number): Promise<void> {
  return api(`/memory/facts/${id}`, emptyResponseSchema, { method: 'DELETE' });
}

export function deleteMemoryUser(userKey: string): Promise<MemoryDeleteUserResponse> {
  return api(`/memory/users/${encodeURIComponent(userKey)}`, memoryDeleteUserResponseSchema, { method: 'DELETE' });
}

export function retryMemorySegment(id: number): Promise<void> {
  return api(`/memory/segments/${id}/retry`, emptyResponseSchema, { method: 'POST', body: '{}' });
}

export function consolidateMemory(): Promise<MemoryConsolidationResult> {
  return api('/memory/consolidate', memoryConsolidationResultSchema, { method: 'POST', body: '{}' });
}
