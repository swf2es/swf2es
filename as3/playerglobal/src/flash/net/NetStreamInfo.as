// From Ruffle (https://github.com/ruffle-rs/ruffle), core/src/avm2/globals/flash/net/NetStreamInfo.as:
// MIT OR Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.

package flash.net
{
	[API("662")]
	public final class NetStreamInfo
	{
		public function NetStreamInfo(arg0:Number, arg1:Number, arg2:Number, arg3:Number, arg4:Number, arg5:Number, arg6:Number, arg7:Number, arg8:Number, arg9:Number, arg10:Number, arg11:Number, arg12:Number, arg13:Number, arg14:Number, arg15:Number, arg16:Number, arg17:Number, arg18:Number, arg19:Number, arg20:Object = null, arg21:Object = null, arg22:String = null, arg23:String = null, arg24:Boolean = true)
		{
			// Which argument is which was found by making one in Flash Player 32.
			this._currentBytesPerSecond = arg0;
			this._byteCount = arg1;
			this._maxBytesPerSecond = arg2;
			this._audioBytesPerSecond = arg3;
			this._audioByteCount = arg4;
			this._videoBytesPerSecond = arg5;
			this._videoByteCount = arg6;
			this._dataBytesPerSecond = arg7;
			this._dataByteCount = arg8;
			this._playbackBytesPerSecond = arg9;
			this._droppedFrames = arg10;
			this._audioBufferByteLength = arg11;
			this._videoBufferByteLength = arg12;
			this._dataBufferByteLength = arg13;
			this._audioBufferLength = arg14;
			this._videoBufferLength = arg15;
			this._dataBufferLength = arg16;
			this._SRTT = arg17;
			this._audioLossRate = arg18;
			this._videoLossRate = arg19;
			this._metaData = arg20;
			this._xmpData = arg21;
			this._uri = arg22;
			this._resourceName = arg23;
			this._isLive = arg24;
		}

		private var _audioBufferByteLength:Number;
		private var _audioBufferLength:Number;
		private var _audioByteCount:Number;
		private var _audioBytesPerSecond:Number;
		private var _audioLossRate:Number;
		private var _byteCount:Number;
		private var _currentBytesPerSecond:Number;
		private var _dataBufferByteLength:Number;
		private var _dataBufferLength:Number;
		private var _dataByteCount:Number;
		private var _dataBytesPerSecond:Number;
		private var _droppedFrames:Number;
		private var _isLive:Boolean;
		private var _maxBytesPerSecond:Number;
		private var _metaData:Object;
		private var _playbackBytesPerSecond:Number;
		private var _resourceName:String;
		private var _SRTT:Number;
		private var _uri:String;
		private var _videoBufferByteLength:Number;
		private var _videoBufferLength:Number;
		private var _videoByteCount:Number;
		private var _videoBytesPerSecond:Number;
		private var _videoLossRate:Number;
		private var _xmpData:Object;

		public function toString():String
		{
			return "currentBytesPerSecond=" + this._currentBytesPerSecond +
				" byteCount=" + this._byteCount +
				" maxBytesPerSecond=" + this._maxBytesPerSecond +
				" audioBytesPerSecond=" + this._audioBytesPerSecond +
				" audioByteCount=" + this._audioByteCount +
				" videoBytesPerSecond=" + this._videoBytesPerSecond +
				" videoByteCount=" + this._videoByteCount +
				" dataBytesPerSecond=" + this._dataBytesPerSecond +
				" dataByteCount=" + this._dataByteCount +
				" playbackBytesPerSecond=" + this._playbackBytesPerSecond +
				" droppedFrames=" + this._droppedFrames +
				" audioBufferLength=" + this._audioBufferLength +
				" videoBufferLength=" + this._videoBufferLength +
				" dataBufferLength=" + this._dataBufferLength +
				" audioBufferByteLength=" + this._audioBufferByteLength +
				" videoBufferByteLength=" + this._videoBufferByteLength +
				" dataBufferByteLength=" + this._dataBufferByteLength +
				" srtt=" + this._SRTT +
				" audioLossRate=" + this._audioLossRate +
				" videoLossRate=" + this._videoLossRate +
				" metaData=" + this._metaData +
				" xmpData=" + this._xmpData +
				" uri=" + this._uri +
				" resourceName=" + this._resourceName +
				" isLive=" + this._isLive;
		}

		public function get audioBufferByteLength():Number
		{
			return this._audioBufferByteLength;
		}

		public function get audioBufferLength():Number
		{
			return this._audioBufferLength;
		}

		public function get audioByteCount():Number
		{
			return this._audioByteCount;
		}

		public function get audioBytesPerSecond():Number
		{
			return this._audioBytesPerSecond;
		}

		public function get audioLossRate():Number
		{
			return this._audioLossRate;
		}

		public function get byteCount():Number
		{
			return this._byteCount;
		}

		public function get currentBytesPerSecond():Number
		{
			return this._currentBytesPerSecond;
		}

		public function get dataBufferByteLength():Number
		{
			return this._dataBufferByteLength;
		}

		public function get dataBufferLength():Number
		{
			return this._dataBufferLength;
		}

		public function get dataByteCount():Number
		{
			return this._dataByteCount;
		}

		public function get dataBytesPerSecond():Number
		{
			return this._dataBytesPerSecond;
		}

		public function get droppedFrames():Number
		{
			return this._droppedFrames;
		}

		[API("672")]
		public function get isLive():Boolean
		{
			return this._isLive;
		}

		public function get maxBytesPerSecond():Number
		{
			return this._maxBytesPerSecond;
		}

		[API("672")]
		public function get metaData():Object
		{
			return this._metaData;
		}

		public function get playbackBytesPerSecond():Number
		{
			return this._playbackBytesPerSecond;
		}

		[API("672")]
		public function get resourceName():String
		{
			return this._resourceName;
		}

		public function get SRTT():Number
		{
			return this._SRTT;
		}

		[API("672")]
		public function get uri():String
		{
			return this._uri;
		}

		public function get videoBufferByteLength():Number
		{
			return this._videoBufferByteLength;
		}

		public function get videoBufferLength():Number
		{
			return this._videoBufferLength;
		}

		public function get videoByteCount():Number
		{
			return this._videoByteCount;
		}

		public function get videoBytesPerSecond():Number
		{
			return this._videoBytesPerSecond;
		}

		public function get videoLossRate():Number
		{
			return this._videoLossRate;
		}

		[API("672")]
		public function get xmpData():Object
		{
			return this._xmpData;
		}
	}
}
