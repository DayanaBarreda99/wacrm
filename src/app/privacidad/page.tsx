import type { Metadata } from "next";

import { BrandLogo } from "@/components/brand/brand-mark";

const EMAIL = "alonzo_1822@hotmail.com";

export const metadata: Metadata = {
  title: "Política de privacidad",
  description: "Qué datos recoge el chatbot de WhatsApp de LOOMA Soluciones Inmobiliarias y cómo pedir que se borren.",
  robots: { index: true, follow: true },
};

/** Public: Meta and clients read it without signing in. Spanish only, like the bot. */
export default function PrivacyPage() {
  return (
    <div className="min-h-dvh bg-background">
      <div className="brand-surface flex justify-center border-b-4 border-primary bg-card py-8">
        <BrandLogo className="h-24" />
      </div>
      <main className="mx-auto max-w-2xl space-y-8 px-5 py-10 leading-relaxed text-foreground">
        <header className="space-y-3">
          <h1 className="text-3xl font-bold">Política de privacidad</h1>
          <p className="text-sm text-muted-foreground">Última actualización: 31 de diciembre de 2026</p>
          <p>
            Esta política explica qué datos personales trata LOOMA Soluciones Inmobiliarias cuando
            escribes a su WhatsApp, donde te atiende Alonzo, nuestro asistente automático, y también
            nuestros asesores.
          </p>
        </header>

        <Section title="Qué datos recogemos">
          <ul className="list-disc space-y-2 pl-5">
            <li><b>Nombre:</b> el que nos dices y el de tu perfil de WhatsApp.</li>
            <li><b>Teléfono:</b> el número desde el que nos escribes.</li>
            <li>
              <b>Mensajes:</b> lo que escribes y los archivos que envías, con su fecha y hora. También
              lo que nos cuentas en ellos, como la propiedad que te interesa, la zona, el presupuesto
              o el horario que prefieres para una visita.
            </li>
            <li>
              <b>DNI:</b> te lo pedimos solo para agendar una visita. Si prefieres no darlo por el
              chat, puedes pedir hablar con un asesor.
            </li>
          </ul>
        </Section>

        <Section title="Para qué los usamos">
          <ul className="list-disc space-y-2 pl-5">
            <li>Atender tus consultas sobre nuestras propiedades y dar seguimiento a tu interés.</li>
            <li>Agendar y coordinar tus visitas.</li>
          </ul>
        </Section>

        <Section title="Con qué servicios se procesan">
          <ul className="list-disc space-y-2 pl-5">
            <li><b>Meta (WhatsApp):</b> recibe y entrega los mensajes.</li>
            <li><b>Supabase:</b> guarda la base de datos y los archivos.</li>
            <li><b>Vercel:</b> aloja nuestro sistema y procesa los mensajes.</li>
          </ul>
          <p>
            Estos servicios pueden guardar o procesar datos fuera del Perú. Si empezamos a usar otro
            servicio, actualizaremos esta página.
          </p>
        </Section>

        <Section title="Cómo protegemos tu DNI">
          <p>
            En nuestro sistema, el número de DNI se guarda cifrado y se muestra oculto. Solo pueden
            ver el número completo los administradores y el asesor que te atiende, y cada consulta
            queda registrada.
          </p>
        </Section>

        <Section title="Cómo pedir que borremos tus datos">
          <p>
            Escribe a{" "}
            <a
              href={`mailto:${EMAIL}?subject=${encodeURIComponent("Borrar mis datos")}`}
              className="font-medium break-all text-primary underline"
            >
              {EMAIL}
            </a>{" "}
            con el asunto «Borrar mis datos» e indica el número de WhatsApp desde el que nos
            escribiste. No envíes tu DNI por correo.
          </p>
          <p>
            Borraremos de nuestro sistema tu nombre, teléfono, mensajes, archivos, DNI y solicitudes
            de visita. Los mensajes que queden en tu WhatsApp puedes borrarlos tú, y las copias que
            conserve Meta se rigen por sus propias políticas.
          </p>
          <p>Al mismo correo puedes pedir ver o corregir tus datos, o hacernos cualquier consulta.</p>
        </Section>
      </main>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">{title}</h2>
      {children}
    </section>
  );
}
