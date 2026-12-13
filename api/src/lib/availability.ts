export const AVAILABILITY_LABELS = {
    available: 'Available',
    limited: 'Limited',
    unavailable: 'Not Available',
} as const;

export type AvailabilityStatus = keyof typeof AVAILABILITY_LABELS;

export function normalizeAvailabilityStatus(value: string): AvailabilityStatus {
    if (value === 'available' || value === 'limited') return value;
    return 'unavailable';
}

export function availabilityLabel(status: AvailabilityStatus): string {
    return AVAILABILITY_LABELS[status];
}
