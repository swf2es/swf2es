// IDataInput's reads and IDataOutput's writes for the classes that keep
// their bytes in a ByteArray and leave both to it: Socket, URLStream and
// FileStream. Each says how: which ByteArray, and when it refuses.
import { avm2 } from "@swf2es/runtime";
import type { As3Classes } from "../../../as3/types.js";

type AsObject = avm2.AsObject;
type Value = avm2.Value;

/** ByteArray's methods, which a stream's of the same names call. */
export type ByteArrayMethod = avm2.MethodName<As3Classes["flash.utils::ByteArray"]>;

/**
 * Calls `method` of the ByteArray that `stream` keeps. The arguments are
 * those the stream's own method was given, which the ByteArray's checks.
 */
type Delegate = (stream: AsObject, method: ByteArrayMethod, ...args: Value[]) => Value;

/**
 * The reads of the class `qualified`, by `read`, but readMultiByte, which
 * is each class's own: URLStream refuses a null character set before it
 * looks whether it is open.
 */
export function registerDataInput(natives: avm2.Natives, qualified: string, read: Delegate): void {
  class DataInputNatives {
    readBytes(bytes: Value, offset: Value = 0, length: Value = 0): void {
      read(this, "readBytes", bytes, offset, length);
    }
    readBoolean(): Value {
      return read(this, "readBoolean");
    }
    readByte(): Value {
      return read(this, "readByte");
    }
    readUnsignedByte(): Value {
      return read(this, "readUnsignedByte");
    }
    readShort(): Value {
      return read(this, "readShort");
    }
    readUnsignedShort(): Value {
      return read(this, "readUnsignedShort");
    }
    readInt(): Value {
      return read(this, "readInt");
    }
    readUnsignedInt(): Value {
      return read(this, "readUnsignedInt");
    }
    readFloat(): Value {
      return read(this, "readFloat");
    }
    readDouble(): Value {
      return read(this, "readDouble");
    }
    readUTF(): Value {
      return read(this, "readUTF");
    }
    readUTFBytes(length: Value): Value {
      return read(this, "readUTFBytes", length);
    }
    readObject(): Value {
      return read(this, "readObject");
    }
  }

  avm2.registerNativeClass(natives, qualified, DataInputNatives);
}

/** The writes of the class `qualified`, by `write`. */
export function registerDataOutput(
  natives: avm2.Natives,
  qualified: string,
  write: Delegate,
): void {
  class DataOutputNatives {
    writeBytes(bytes: Value, offset: Value = 0, length: Value = 0): void {
      write(this, "writeBytes", bytes, offset, length);
    }
    writeBoolean(value: Value): void {
      write(this, "writeBoolean", value);
    }
    writeByte(value: Value): void {
      write(this, "writeByte", value);
    }
    writeShort(value: Value): void {
      write(this, "writeShort", value);
    }
    writeInt(value: Value): void {
      write(this, "writeInt", value);
    }
    writeUnsignedInt(value: Value): void {
      write(this, "writeUnsignedInt", value);
    }
    writeFloat(value: Value): void {
      write(this, "writeFloat", value);
    }
    writeDouble(value: Value): void {
      write(this, "writeDouble", value);
    }
    writeMultiByte(value: Value, charset: Value): void {
      write(this, "writeMultiByte", value, charset);
    }
    writeUTF(value: Value): void {
      write(this, "writeUTF", value);
    }
    writeUTFBytes(value: Value): void {
      write(this, "writeUTFBytes", value);
    }
    writeObject(value: Value): void {
      write(this, "writeObject", value);
    }
  }

  avm2.registerNativeClass(natives, qualified, DataOutputNatives);
}
