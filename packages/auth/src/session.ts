export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName?: string;
  phone?: string;
}

export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  expiresAt?: number;
  user: AuthenticatedUser;
}
