'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button, Input, Label, Card, CardContent } from '@saas/ui';
import { ThemeToggle } from '@/components/theme-provider';
import { Utensils, AlertCircle } from 'lucide-react';
import { getSupabaseBrowserClient } from '@/lib/supabase';

export default function SignUpPage() {
  const router = useRouter();
  const [fullName, setFullName] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [isLoading, setIsLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError(null);

    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setError(
        'Supabase não configurado no ambiente. Configure NEXT_PUBLIC_SUPABASE_URL e NEXT_PUBLIC_SUPABASE_ANON_KEY no arquivo .env.local.'
      );
      setIsLoading(false);
      return;
    }

    try {
      const { data, error: authError } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: `${window.location.origin}/auth/callback?next=/onboarding`,
          data: {
            full_name: fullName,
          },
        },
      });

      if (authError || !data.user) {
        if (authError?.status === 429) {
          throw new Error('O limite de envio de e-mails foi atingido. Aguarde antes de tentar novamente.');
        }
        throw new Error('Não foi possível concluir o cadastro. Verifique os dados e tente novamente.');
      }

      if (data.session && data.user.email_confirmed_at) {
        router.push('/onboarding');
      } else {
        // Confirmação de e-mail pode ser necessária dependendo da config do Supabase
        setError(
          'Conta criada! Se o envio de e-mail de confirmação estiver ativo no Supabase, verifique sua caixa de entrada antes de prosseguir.'
        );
      }
    } catch (err: any) {
      setError(err.message || 'Erro ao criar conta');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col justify-center items-center p-4 bg-background">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>

      <div className="w-full max-w-md space-y-6">
        <div className="flex flex-col items-center text-center">
          <div className="h-12 w-12 rounded-2xl bg-primary flex items-center justify-center text-primary-foreground shadow-lg shadow-primary/25 mb-3">
            <Utensils className="h-6 w-6" />
          </div>
          <h2 className="text-2xl font-bold tracking-tight text-foreground">Criar Nova Conta</h2>
          <p className="text-sm text-muted-foreground mt-1">
            Comece a transformar a gestão do seu delivery agora mesmo
          </p>
        </div>

        <Card className="border-border shadow-xl">
          <CardContent className="pt-6">
            {error && (
              <div className="mb-4 p-3 rounded-lg bg-destructive/10 border border-destructive/20 text-destructive text-sm flex items-start gap-2">
                <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <Label htmlFor="fullName" required>
                  Seu Nome Completo
                </Label>
                <Input
                  id="fullName"
                  type="text"
                  required
                  placeholder="Ex: João da Silva"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  disabled={isLoading}
                />
              </div>

              <div>
                <Label htmlFor="email" required>
                  E-mail Profissional
                </Label>
                <Input
                  id="email"
                  type="email"
                  required
                  placeholder="joao@restaurante.com.br"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={isLoading}
                />
              </div>

              <div>
                <Label htmlFor="password" required>
                  Senha de Acesso
                </Label>
                <Input
                  id="password"
                  type="password"
                  required
                  placeholder="Mínimo de 6 caracteres"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={isLoading}
                />
              </div>

              <Button
                type="submit"
                variant="primary"
                className="w-full mt-2"
                isLoading={isLoading}
              >
                Cadastrar e Continuar
              </Button>
            </form>
          </CardContent>
        </Card>

        <p className="text-center text-sm text-muted-foreground">
          Já possui uma conta?{' '}
          <Link href="/login" className="text-primary font-semibold hover:underline">
            Faça login
          </Link>
        </p>
      </div>
    </div>
  );
}
