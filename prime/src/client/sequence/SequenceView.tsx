import { EpicPlaceholder } from "../EpicPlaceholder.tsx";

export default function SequenceView(props: { epicId: string }) {
  return <EpicPlaceholder epicId={props.epicId} view="Sequence" />;
}
