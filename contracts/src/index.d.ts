export interface Availability {
    status: 'available' | 'limited' | 'unavailable';
    message: string;
    acceptingRequests: boolean;
}

export interface PublicConfig {
    turnstileSiteKey: string | null;
    devSkip2fa: boolean;
}

export interface CreateRequestResponse {
    ok: true;
    id: string;
    token: string;
    threadPath: string;
}

export interface ThreadRequest {
    reference: string;
    name: string;
    projectType: string;
    budget: string | null;
    deadline: string | null;
    message: string;
    status: string;
    createdAt: string;
}

export interface ThreadMessage {
    author: 'client' | 'admin';
    body: string;
    created_at: string;
}

export interface ThreadResponse {
    ok: true;
    request: ThreadRequest;
    messages: ThreadMessage[];
}

export interface LoginResponse {
    ok: true;
    csrfToken: string;
    username: string;
}

export type PasswordLoginResponse =
    | { ok: true; next: 'second-factor'; username: string }
    | {
        ok: true;
        next: 'enroll-second-factor';
        username: string;
        secret: string;
        otpauthUri: string;
        qrDataUri: string;
    }
    | { ok: true; next: 'authenticated'; username: string; csrfToken: string };

export interface SecondFactorEnrollmentResponse extends LoginResponse {
    recoveryCodes: string[];
}

export interface MeResponse {
    ok: true;
    username: string | null;
    csrfToken: string;
}

export interface AdminUserSummary {
    id: number;
    username: string;
    createdAt: string;
    passkeyCount: number;
}

export interface CreateAdminUserResponse {
    ok: true;
    user: AdminUserSummary;
}

export interface ServiceRequest {
    public_id: string;
    name: string;
    email: string;
    project_type: string;
    budget: string | null;
    deadline: string | null;
    message: string;
    status: string;
    admin_notes: string | null;
    scheduled_start: string | null;
    scheduled_end: string | null;
    access_token: string | null;
    source: 'form' | 'manual';
    created_at: string;
    updated_at: string;
    msg_count: number;
    unread: number;
    last_message_at: string | null;
}

export interface RequestsPayload {
    ok: true;
    requests: ServiceRequest[];
    total: number;
    counts: Record<string, number>;
}

export interface AdminThreadResponse {
    ok: true;
    messages: ThreadMessage[];
}
