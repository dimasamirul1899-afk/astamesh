package id.astastore.astamesh;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MuseLoginPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
