function calledByProbe(): string {
  return 'called';
}

function neverCalledByProbe(): string {
  return 'never';
}

const table = { calledByProbe, neverCalledByProbe };

export default {
  fetch(): Response {
    return new Response(table.calledByProbe());
  },
};
