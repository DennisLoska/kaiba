import { EpicPlaceholder } from "../EpicPlaceholder.tsx";

export default function CanvasView(props: { epicId: string }) {
  return <EpicPlaceholder epicId={props.epicId} view="Canvas" />;
}
