import type { FlowTemplateNode } from "./templates";

/**
 * The "Alonzo" conversation. In Spanish whatever the panel's language is:
 * these are the words customers in Peru read. The team edits its own copy.
 *
 * CONSENT_TEXT was given by the business word for word.
 */
export const CONSENT_TEXT =
  "Para agendar tu visita necesito tu DNI, solo lo usaremos para eso. ¿Estás de acuerdo?";

export const ALONZO_NODES: FlowTemplateNode[] = [
  { node_key: "start", node_type: "start", config: { next_node_key: "known_client" } },
  {
    node_key: "known_client",
    node_type: "condition",
    config: {
      subject: "var",
      subject_key: "name",
      operator: "present",
      true_next: "greet_back",
      false_next: "ask_name",
    },
  },
  {
    node_key: "greet_back",
    node_type: "send_message",
    config: {
      text: "¡Hola de nuevo, {{vars.name}}!",
      next_node_key: "choose_property",
    },
  },
  {
    node_key: "ask_name",
    node_type: "collect_input",
    config: {
      prompt_text: "¡Hola! Mi nombre es {{vars.assistant_name}}, ¿cuál es tu nombre?",
      var_key: "name",
      save_to: "full_name",
      invalid_text: "¿Me dices tu nombre, por favor? Por ejemplo: Ana Quispe.",
      next_node_key: "choose_property",
    },
  },
  {
    node_key: "choose_property",
    node_type: "property_menu",
    config: {
      text: "¿Qué propiedad te gustaría ver?",
      retry_text: "¿Cuál de estas te interesa?",
      other_label: "Busco otra cosa",
      next_node_key: "is_returning",
      other_next: "ask_looking_for",
      none_next: "no_properties",
    },
  },
  {
    node_key: "no_properties",
    node_type: "send_message",
    config: {
      text: "Por ahora no tengo una propiedad lista para mostrarte, pero puedo anotar lo que buscas.",
      next_node_key: "ask_looking_for",
    },
  },
  {
    node_key: "is_returning",
    node_type: "condition",
    config: {
      subject: "var",
      subject_key: "returning",
      operator: "present",
      true_next: "intro_back",
      false_next: "intro_property",
    },
  },
  {
    node_key: "intro_property",
    node_type: "send_message",
    config: {
      text: "¡Un gusto, {{vars.name}}! Te dejo la información y fotos de la propiedad",
      next_node_key: "show_property",
    },
  },
  {
    node_key: "intro_back",
    node_type: "send_message",
    config: { text: "Te dejo la información y fotos de la propiedad", next_node_key: "show_property" },
  },
  {
    node_key: "show_property",
    node_type: "send_property",
    config: {
      pdf_caption: "Aquí tienes el PDF con más detalles.",
      next_node_key: "ask_fit",
      unavailable_next: "no_longer_available",
    },
  },
  {
    node_key: "no_longer_available",
    node_type: "send_message",
    config: {
      text: "Esa propiedad ya no está disponible, pero puedo anotar lo que buscas.",
      next_node_key: "ask_looking_for",
    },
  },
  {
    node_key: "ask_fit",
    node_type: "send_buttons",
    config: {
      text: "¿Encaja con lo que buscas?",
      retry_text: "¿Te gustaría agendar una visita o prefieres que busquemos otra cosa?",
      buttons: [
        { reply_id: "visit", title: "Agendar visita", next_node_key: "mark_interested" },
        { reply_id: "other", title: "Busco otra cosa", next_node_key: "ask_looking_for" },
      ],
    },
  },
  {
    node_key: "mark_interested",
    node_type: "lead_action",
    config: { action: "mark_interested", next_node_key: "ask_consent" },
  },
  {
    node_key: "ask_consent",
    node_type: "send_buttons",
    config: {
      text: CONSENT_TEXT,
      buttons: [
        { reply_id: "accept", title: "Sí, acepto", next_node_key: "save_consent" },
        { reply_id: "advisor", title: "Hablar con un asesor", next_node_key: "to_advisor" },
      ],
    },
  },
  {
    node_key: "save_consent",
    node_type: "lead_action",
    config: { action: "save_consent", next_node_key: "ask_dni" },
  },
  {
    node_key: "ask_dni",
    node_type: "collect_input",
    config: {
      prompt_text: "Para agendar una visita, por favor déjame tu número de DNI y la fecha y hora que te conviene.",
      var_key: "dni",
      validation: "dni",
      invalid_text: "El DNI debe tener exactamente 8 dígitos. Por ejemplo: 12345678. ¿Me lo escribes otra vez?",
      next_node_key: "ask_visit_time",
    },
  },
  {
    node_key: "ask_visit_time",
    node_type: "collect_input",
    config: {
      prompt_text: "¿Qué día y a qué hora te gustaría visitarla? Por ejemplo: sábado a las 10 a. m.",
      var_key: "visit_time",
      validation: "schedule",
      invalid_text: "¿Me indicas el día y la hora? Por ejemplo: sábado a las 10 a. m.",
      next_node_key: "confirm_visit",
    },
  },
  {
    node_key: "confirm_visit",
    node_type: "send_buttons",
    config: {
      text: "Este es el resumen de tu solicitud:\n\n• Propiedad: {{vars.property_name}}\n• Nombre: {{vars.name}}\n• DNI: {{vars.dni}}\n• Día y hora: {{vars.visit_time}}\n\n¿Está todo bien?",
      retry_text: "¿Envío tu solicitud de visita o quieres cambiar el horario?",
      buttons: [
        { reply_id: "confirm", title: "Sí, enviar", next_node_key: "request_visit" },
        { reply_id: "change", title: "Cambiar horario", next_node_key: "ask_visit_time" },
        { reply_id: "advisor", title: "Hablar con un asesor", next_node_key: "to_advisor" },
      ],
    },
  },
  {
    node_key: "request_visit",
    node_type: "lead_action",
    config: { action: "request_visit", time_var: "visit_time", next_node_key: "visit_requested" },
  },
  {
    node_key: "visit_requested",
    node_type: "send_message",
    config: {
      text: "¡Listo, {{vars.name}}! Registré tu solicitud. Un asesor revisará el horario y te confirmará la visita por este mismo chat.",
      next_node_key: "end",
    },
  },
  {
    node_key: "ask_looking_for",
    node_type: "collect_input",
    config: {
      prompt_text: "Cuéntame, ¿qué estás buscando? Por ejemplo: casa de 3 dormitorios con cochera.",
      var_key: "looking_for",
      save_to: "looking_for",
      next_node_key: "ask_zone",
    },
  },
  {
    node_key: "ask_zone",
    node_type: "collect_input",
    config: {
      prompt_text: "¿En qué zona te gustaría?",
      var_key: "zone",
      save_to: "zone",
      next_node_key: "ask_budget",
    },
  },
  {
    node_key: "ask_budget",
    node_type: "collect_input",
    config: {
      prompt_text: "¿Qué presupuesto tienes en mente?",
      var_key: "budget",
      save_to: "budget",
      next_node_key: "search_saved",
    },
  },
  {
    node_key: "search_saved",
    node_type: "send_message",
    config: {
      text: "Gracias, {{vars.name}}. Ya anoté lo que buscas. Si tenemos algo que encaje, un asesor te escribirá por este mismo chat.",
      next_node_key: "end",
    },
  },
  {
    node_key: "to_advisor",
    node_type: "handoff",
    config: { note: "El cliente pidió hablar con un asesor.", notify_customer: true },
  },
  { node_key: "end", node_type: "end", config: {} },
];
