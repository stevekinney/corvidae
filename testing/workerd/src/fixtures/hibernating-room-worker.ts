/** The server end of a socket, as far as a hibernatable handler uses it. */
type ServerSocket = { send(message: string): void };

declare const WebSocketPair: new () => { 0: unknown; 1: ServerSocket };

type State = { acceptWebSocket(socket: ServerSocket): void };

type Environment = {
  ROOM: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
};

/** Holds hibernatable sockets and answers each message with how many this instance has heard. */
export class Room {
  /** Instance memory only, so a new instance counts from one again. */
  #heard = 0;

  constructor(private readonly state: State) {}

  fetch(): Response {
    const { 0: client, 1: server } = new WebSocketPair();
    this.state.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  }

  webSocketMessage(socket: ServerSocket, message: string): void {
    this.#heard += 1;
    socket.send(`${message}:${this.#heard}`);
  }
}

export default {
  /** The path names the room: `/lobby` reaches the object `idFromName('lobby')`. */
  fetch(request: Request, environment: Environment): Promise<Response> {
    const name = new URL(request.url).pathname.slice(1);
    return environment.ROOM.get(environment.ROOM.idFromName(name)).fetch(request);
  },
};
