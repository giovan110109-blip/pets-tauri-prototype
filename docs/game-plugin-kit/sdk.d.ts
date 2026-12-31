/** 只包含当前座位可见的数据；宿主令牌、邮箱与房间定位信息不属于插件协议。 */
export type Seat = 0 | 1;
export type JSONValue = null | boolean | string | number | JSONValue[] | { [key:string]:JSONValue };
export type JSONRecord = { [key:string]:JSONValue };
export type RoomView<State extends JSONRecord = JSONRecord> = Readonly<{
  selfSeat: Seat; turnSeat: Seat | null; status: 'invited' | 'active' | 'finished' | 'cancelled';
  revision: number; deadlineAt: number | string | null; serverNow: number | string;
  gameState: State;
  result: { winnerSeat: Seat | null; reason: string } | null;
}>;
export type Action<P extends JSONRecord = JSONRecord> = {
  actionId:string; expectedRevision:number; type:string; payload:P;
};
export interface PluginSDK<State extends JSONRecord = JSONRecord> {
  ready():Promise<RoomView<State>>;
  onState(listener:(room:RoomView<State>)=>void):()=>void;
  submitAction(action:Action):Promise<RoomView<State>>;
  exit():void;
}
/** 只属于 connect-n@1 的业务形状，不是基础 SDK 的必填字段。 */
export type ConnectNState = { board: (Seat | null)[][] };
declare global {interface Window {GiovanGame: PluginSDK}}
